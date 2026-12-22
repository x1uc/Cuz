import * as boardSchema from '../../../db/schema'
import { getBoardAttachmentBlob } from '../../../lib/engine'

function encodeContentDisposition(disposition: 'inline' | 'attachment', filename: string): string {
  const safeAscii = filename.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_')
  const encoded = encodeURIComponent(filename)
  return `${disposition}; filename="${safeAscii}"; filename*=UTF-8''${encoded}`
}

export default defineEventHandler(async (event) => {
  await ensureSqlitePragmas()
  const db = useSqliteDb(boardSchema)

  const id = getRouterParam(event, 'id')
  if (!id) {
    throw createError({ statusCode: 400, statusMessage: '缺少附件 ID' })
  }

  const attachment = await getBoardAttachmentBlob(db, id)
  if (!attachment) {
    throw createError({ statusCode: 404, statusMessage: '附件不存在' })
  }

  const query = getQuery(event)
  const forceDownload = query.download === '1' || query.download === 'true'
  const disposition: 'inline' | 'attachment' = forceDownload ? 'attachment' : 'inline'

  setHeader(event, 'Content-Type', attachment.mimeType)
  setHeader(event, 'Content-Length', attachment.data.byteLength)
  setHeader(event, 'Cache-Control', 'public, max-age=31536000, immutable')
  setHeader(event, 'X-Content-Type-Options', 'nosniff')
  setHeader(event, 'Content-Disposition', encodeContentDisposition(disposition, attachment.originalName))

  return attachment.data
})
