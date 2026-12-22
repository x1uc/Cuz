import { z } from 'zod'
import { getTurnFiles, setTurnReply } from '../../../../channels/attachments'
import * as boardSchema from '../db/schema'
import {
  addBoardAttachments,
  archiveBoardItem,
  BOARD_PRIORITY_LABELS,
  BOARD_STATUS_LABELS,
  type BoardAttachmentInputFile,
  BoardValidationError,
  createBoardItem,
  detectBoardImageMime,
  getBoardCounts,
  listBoardItems,
  listBoardProjects,
  updateBoardItem
} from '../lib/engine'

function extractTurnImages(
  token: string | undefined,
  mediaId: string | undefined,
  options: { onlyIfUnconsumed?: boolean } = {}
): BoardAttachmentInputFile[] {
  if (!token && !mediaId) return []
  const media = getTurnFiles(token, mediaId)
  if (!media?.files.length) return []
  if (
    options.onlyIfUnconsumed &&
    !mediaId &&
    (media as { filesConsumed?: boolean }).filesConsumed
  ) {
    return []
  }

  const images: BoardAttachmentInputFile[] = []
  for (const file of media.files) {
    if (detectBoardImageMime(file.data)) {
      images.push({ filename: file.filename, data: file.data })
    }
  }
  return images
}

const TASK_RULE_PREFIX = '【触发条件】仅当用户本次消息指令中包含 "task"（不区分大小写）时调用本工具；普通聊天或未包含 task 关键词时不要调用。'

export default defineNitroPlugin(() => {
  registerMcpPlugin('board', (server) => {
    // 1. board_create
    server.registerTool(
      'board_create',
      {
        title: '新增看板任务',
        description:
          `${TASK_RULE_PREFIX}向个人任务看板新增一条待办卡片。仅当用户指令包含 task（且没有指定具体 HH:mm 提醒时间或每周重复规则）时调用，不要误放到 tasks_* 日程提醒。请结合当前描述与历史对话推断所属项目 project（可先通过 board_list 查看已有 projects 列表并优先复用既有项目名，如「韩国版本」「萝小海」），同时保持 title 简洁、不再把项目名写成 title 前缀。支持 4 档优先级标签：xhigh=极高、high=高、medium=中（默认）、low=低（不着急/以后再做）。当前轮次消息附带的图片会自动关联到新卡片，仅在引用之前已回复消息的截图时传入 mediaId。`,
        inputSchema: {
          title: z.string().min(1).describe('任务标题（简洁写具体事项，不要重复包含项目名称前缀）'),
          project: z
            .string()
            .nullable()
            .optional()
            .describe('可选所属项目名称（如「韩国版本」「萝小海」）。请结合历史对话与 board_list 返回的 projects 列表复用已有项目名保持统一；不要再把项目名重复写成 title 前缀。'),
          notes: z.string().optional().describe('可选备注说明或上下文'),
          priority: z
            .enum(['xhigh', 'high', 'medium', 'low'])
            .optional()
            .describe('优先级：xhigh=极高，high=高，medium=中（默认），low=低'),
          status: z
            .enum(['todo', 'done'])
            .optional()
            .describe('任务状态：todo=未完成（默认），done=已完成'),
          mediaId: z
            .string()
            .uuid()
            .optional()
            .describe('仅在引用之前已回复消息中的图片附件时传入对应的工作台附件编号；本轮或未回复图片会自动附加')
        }
      },
      async (args, extra) => {
        const title = args.title.trim()
        if (!title) {
          return {
            isError: true,
            content: [{ type: 'text', text: '任务标题不能为空。' }]
          }
        }

        const rawToken = extra.requestInfo?.headers['x-workbench-turn']
        const token = typeof rawToken === 'string' && rawToken ? rawToken : undefined

        try {
          const imageFiles = extractTurnImages(token, args.mediaId)
          await ensureSqlitePragmas()
          const db = useSqliteDb(boardSchema)
          const [item] = await Promise.all([
            createBoardItem(db, {
              title,
              project: args.project ?? null,
              notes: args.notes ?? null,
              priority: args.priority ?? 'medium',
              status: args.status ?? 'todo',
              files: imageFiles
            })
          ])
          const projects = await listBoardProjects(db)

          if (token && imageFiles.length > 0) {
            setTurnReply(
              token,
              `已加入任务看板「${item.title}」（附 ${imageFiles.length} 张图）`,
              { consumeFiles: true }
            )
          }

          return {
            content: [{ type: 'text', text: JSON.stringify({ item, projects }, null, 2) }]
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          return {
            isError: true,
            content: [{ type: 'text', text: msg }]
          }
        }
      }
    )

    // 2. board_list
    server.registerTool(
      'board_list',
      {
        title: '查看看板任务',
        description:
          `${TASK_RULE_PREFIX}查看个人任务看板中的卡片列表、各状态计数及已有项目列表 projects（返回 brd_... ID、project、优先级、创建时间及附件列表）。未完成任务按优先级降序（极高 > 高 > 中 > 低）+ 创建时间升序排列。默认仅返回未归档的未完成（todo）任务，传 includeDone: true 或 status: "done" 可查看已完成任务，传 includeArchived: true 可查看已归档任务。`,
        inputSchema: {
          status: z.enum(['todo', 'done']).optional().describe('按状态筛选：todo / done'),
          priority: z
            .enum(['xhigh', 'high', 'medium', 'low'])
            .optional()
            .describe('按优先级筛选：xhigh / high / medium / low'),
          project: z.string().optional().describe('按所属项目名称筛选'),
          includeDone: z.boolean().optional().describe('未指定 status 时是否包含已完成任务，默认 false'),
          includeArchived: z.boolean().optional().describe('是否包含已归档任务，默认 false'),
          query: z.string().optional().describe('按标题、项目或备注关键词过滤')
        }
      },
      async (args) => {
        await ensureSqlitePragmas()
        const db = useSqliteDb(boardSchema)

        const [items, counts, projects] = await Promise.all([
          listBoardItems(db, {
            status: args.status,
            priority: args.priority,
            project: args.project,
            includeDone: args.status === 'done' ? true : (args.includeDone ?? false),
            includeArchived: args.includeArchived ?? false,
            query: args.query
          }),
          getBoardCounts(db),
          listBoardProjects(db)
        ])

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  statusLabels: BOARD_STATUS_LABELS,
                  priorityLabels: BOARD_PRIORITY_LABELS,
                  counts,
                  projects,
                  items
                },
                null,
                2
              )
            }
          ]
        }
      }
    )

    // 3. board_update
    server.registerTool(
      'board_update',
      {
        title: '更新看板任务',
        description:
          `${TASK_RULE_PREFIX}更新看板任务标题/所属项目/备注、调整优先级（xhigh / high / medium / low）、在 todo（未完成）与 done（已完成）间切换状态、恢复已归档任务（isArchived: false），或将当前消息/历史 mediaId 中的截图补充附加到已有看板卡片。`,
        inputSchema: {
          id: z.string().min(1).describe('看板任务 ID，如 brd_xxxxxxxxxxxx'),
          title: z.string().min(1).optional().describe('新标题'),
          project: z.string().nullable().optional().describe('新所属项目名称（传 null 可清空）'),
          notes: z.string().nullable().optional().describe('新备注（传 null 可清空）'),
          priority: z
            .enum(['xhigh', 'high', 'medium', 'low'])
            .optional()
            .describe('新优先级：xhigh=极高，high=高，medium=中，low=低'),
          status: z.enum(['todo', 'done']).optional().describe('目标状态：todo / done'),
          isArchived: z.boolean().optional().describe('归档状态（传 false 可恢复已归档任务）'),
          mediaId: z
            .string()
            .uuid()
            .optional()
            .describe('补充引用之前已回复消息中的图片附件编号'),
          attachImages: z
            .boolean()
            .optional()
            .describe('是否将当前轮次未消费的截图附加到该卡片（默认在有未消费图片时自动附加，传 false 可跳过）')
        }
      },
      async (args, extra) => {
        if (args.title !== undefined && !args.title.trim()) {
          return {
            isError: true,
            content: [{ type: 'text', text: '任务标题不能为空。' }]
          }
        }

        const rawToken = extra.requestInfo?.headers['x-workbench-turn']
        const token = typeof rawToken === 'string' && rawToken ? rawToken : undefined

        try {
          await ensureSqlitePragmas()
          const db = useSqliteDb(boardSchema)

          let item = await updateBoardItem(db, args.id, {
            title: args.title,
            project: args.project,
            notes: args.notes,
            priority: args.priority,
            status: args.status,
            isArchived: args.isArchived
          })

          if (!item) {
            return {
              isError: true,
              content: [{ type: 'text', text: `未找到看板任务：${args.id}` }]
            }
          }

          const shouldCheckImages =
            args.mediaId !== undefined ||
            args.attachImages === true ||
            (args.attachImages !== false && Boolean(token))

          if (shouldCheckImages) {
            const forceAttach = args.mediaId !== undefined || args.attachImages === true
            const imageFiles = extractTurnImages(token, args.mediaId, {
              onlyIfUnconsumed: !forceAttach
            })

            if (imageFiles.length > 0) {
              const attached = await addBoardAttachments(db, args.id, imageFiles)
              item = attached.item

              if (token) {
                setTurnReply(
                  token,
                  `已更新任务看板「${item.title}」（新增 ${imageFiles.length} 张图）`,
                  { consumeFiles: true }
                )
              }
            }
          }

          return {
            content: [{ type: 'text', text: JSON.stringify({ item }, null, 2) }]
          }
        } catch (err) {
          const msg = err instanceof BoardValidationError || err instanceof Error ? err.message : String(err)
          return {
            isError: true,
            content: [{ type: 'text', text: msg }]
          }
        }
      }
    )

    // 4. board_archive
    server.registerTool(
      'board_archive',
      {
        title: '归档看板任务',
        description: `${TASK_RULE_PREFIX}软归档隐藏指定看板任务（brd_xxx），保留全部任务数据与图片附件不执行物理删除。`,
        inputSchema: {
          id: z.string().min(1).describe('看板任务 ID，如 brd_xxxxxxxxxxxx')
        }
      },
      async ({ id }) => {
        await ensureSqlitePragmas()
        const db = useSqliteDb(boardSchema)
        const item = await archiveBoardItem(db, id)

        if (!item) {
          return {
            isError: true,
            content: [{ type: 'text', text: `未找到看板任务：${id}` }]
          }
        }

        return {
          content: [{ type: 'text', text: JSON.stringify({ ok: true, id, item }, null, 2) }]
        }
      }
    )
  })
})
