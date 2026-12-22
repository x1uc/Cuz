import * as boardSchema from '../../../db/schema'
import type { BoardPriority, BoardStatus } from '../../../db/schema'
import {
  getBoardCounts,
  isValidBoardPriority,
  isValidBoardStatus,
  listBoardItems
} from '../../../lib/engine'

function parseFilterParam<T extends string>(
  raw: unknown,
  validator: (value: unknown) => value is T,
  errorMessage: string
): T[] | undefined {
  if (raw === undefined) return undefined
  const parts = (Array.isArray(raw) ? raw : [raw])
    .flatMap((entry) => (typeof entry === 'string' ? entry.split(',') : []))
    .map((entry) => entry.trim())
    .filter(Boolean)

  if (parts.length === 0) return undefined

  const values: T[] = []
  for (const part of parts) {
    if (!validator(part)) {
      throw createError({ statusCode: 400, statusMessage: errorMessage })
    }
    values.push(part)
  }
  return values
}

export default defineEventHandler(async (event) => {
  await ensureSqlitePragmas()
  const db = useSqliteDb(boardSchema)

  const query = getQuery(event)
  const status = parseFilterParam<BoardStatus>(query.status, isValidBoardStatus, '无效的状态筛选值')
  const priority = parseFilterParam<BoardPriority>(
    query.priority,
    isValidBoardPriority,
    '无效的优先级筛选值'
  )
  const q = typeof query.q === 'string' ? query.q : undefined

  const [items, counts] = await Promise.all([
    listBoardItems(db, { status, priority, query: q, includeDone: true }),
    getBoardCounts(db)
  ])

  return {
    items,
    counts
  }
})
