import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { openMediaTurn, type ChannelFile } from './attachments'
import { promptPi } from './pi-rpc'
import type { MessageHandler } from './types'

const CHANNEL_LABELS: Record<string, string> = {
  wechat: '微信',
  feishu: '飞书',
  telegram: 'Telegram',
  discord: 'Discord'
}

const systemPrompt = [
  '你是个人工作台的消息助手。',
  '整个个人工作台依赖 MCP 工具，请仔细阅读 MCP 工具的描述，按 MCP 工具的说明查询或执行用户明确要求的操作。',
].join('\n')

function imageExtension(image: Buffer) {
  if (image.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'png'
  if (image[0] === 255 && image[1] === 216 && image[2] === 255) return 'jpg'
  if (image.toString('ascii', 0, 3) === 'GIF') return 'gif'
  if (image.toString('ascii', 0, 4) === 'RIFF' && image.toString('ascii', 8, 12) === 'WEBP') return 'webp'
  return undefined
}

export const handlePiMessage: MessageHandler = async (message, signal, context) => {
  const { channelId, accountId, conversationId } = message
  const session = createHash('sha256').update(JSON.stringify([channelId, accountId, conversationId])).digest('hex')
  const { text, images = [], recordings = [] } = message
  const imageOnly = images.length > 0 && !text.trim() && !recordings.length
  signal.throwIfAborted()
  const userExecutable = join(homedir(), '.local', 'bin', 'pi')
  const executable = process.env.WORKBENCH_PI_EXECUTABLE || (existsSync(userExecutable) ? userExecutable : 'pi')
  const port = process.env.NITRO_PORT || process.env.PORT || '3000'
  const url = process.env.WORKBENCH_MCP_URL || `http://127.0.0.1:${port}/api/mcp`
  const channelLabel = CHANNEL_LABELS[channelId] ?? channelId

  const sessions = resolve('data/pi-sessions')
  const sessionPath = join(sessions, session + '.jsonl')
  let mediaTurn: ReturnType<typeof openMediaTurn> | undefined
  try {
    await mkdir(sessions, { recursive: true, mode: 0o700 })
    const inputImages = []
    const attachments: ChannelFile[] = []
    for (const image of images) {
      const extension = imageExtension(image)
      if (!extension) return '暂时无法读取这张图片，请发送 JPG、PNG、GIF 或 WebP 图片。'
      inputImages.push({ type: 'image' as const, data: image.toString('base64'), mimeType: extension === 'jpg' ? 'image/jpeg' : 'image/' + extension })
      attachments.push({ filename: `image-${attachments.length + 1}.${extension}`, data: image })
    }
    for (const [index, recording] of recordings.entries()) {
      attachments.push({
        filename: `voice-${index + 1}.wav`,
        data: recording.wav,
        transcript: recording.transcript,
        original: { data: recording.original, filename: recording.filename }
      })
    }
    const previousCount = context?.files.length ?? 0
    mediaTurn = openMediaTurn(session, attachments, message.missingVoice, context)
    const { token, mediaId } = mediaTurn
    const prompt = [
      previousCount && `本轮已有 ${previousCount} 个未回复附件，保存时由工作台自动附加，请勿重复引用。`,
      mediaId && `工作台附件编号 mediaId=${mediaId}（${images.length} 张图片，${recordings.length} 段录音）`,
      message.missingVoice && `${channelLabel}只提供了可用的转写，原录音不可用，请告知用户。`,
      text.trim() && `${channelLabel}消息正文：\n${text.trim()}`
    ].filter(Boolean).join('\n')
    const reply = await promptPi(executable, [
      '--session', sessionPath, '--no-approve', '--no-extensions',
      ...(imageOnly || context?.interrupt.aborted ? ['--no-tools'] : [
        '--extension', 'builtin:mcp',
        '--extension', resolve('channels/pi-workbench.mjs'),
        '--tools', 'mcp__cindypivot_workbench__*'
      ]),
      '--no-context-files', '--no-skills', '--no-prompt-templates',
      '--append-system-prompt', systemPrompt
    ], { ...process.env, WORKBENCH_MCP_URL: url, WORKBENCH_TURN: token },
    { message: prompt, images: inputImages }, signal, context?.interrupt)
    if (context?.interrupt.aborted) return null
    if (context && mediaTurn?.replyImage) {
      context.replyImage = mediaTurn.replyText
        ? { ...mediaTurn.replyImage, imageOnly: false }
        : mediaTurn.replyImage
    }
    if (imageOnly && reply) return '收到'
    return mediaTurn.replyText || reply || 'Pi 没有返回回复。'
  } catch (error) {
    signal.throwIfAborted()
    if (mediaTurn?.replyText) {
      if (context && mediaTurn.replyImage) {
        context.replyImage = { ...mediaTurn.replyImage, imageOnly: false }
      }
      return mediaTurn.replyText
    }
    console.warn('[pi] 消息处理失败', error instanceof Error ? error.name : '')
    return 'Pi 未能完成这条消息。如果请求涉及写入，请先在工作台确认结果。'
  } finally {
    if (mediaTurn?.filesConsumed && context) {
      context.files = []
      context.missingVoice = false
    }
    mediaTurn?.close()
  }
}
