import { eq } from 'drizzle-orm'
import * as feedSchema from '../../../db/schema'
import { feedAttachmentBlobs, feedAttachments } from '../../../db/schema'

function toBuffer(raw: unknown): Buffer {
  if (Buffer.isBuffer(raw)) return raw
  if (raw instanceof Uint8Array) return Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength)
  if (raw instanceof ArrayBuffer) return Buffer.from(raw)
  throw new Error('Unexpected BLOB payload type from SQLite')
}

function encodeContentDisposition(disposition: 'inline' | 'attachment', filename: string): string {
  const safeAscii = filename.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_')
  const encoded = encodeURIComponent(filename)
  return `${disposition}; filename="${safeAscii}"; filename*=UTF-8''${encoded}`
}

export default defineEventHandler(async (event) => {
  await ensureSqlitePragmas()
  const db = useSqliteDb(feedSchema)

  const id = getRouterParam(event, 'id')
  if (!id) {
    throw createError({ statusCode: 400, statusMessage: '缺少附件 ID' })
  }

  const rows = await db
    .select()
    .from(feedAttachments)
    .where(eq(feedAttachments.id, id))
    .limit(1)

  const meta = rows[0]
  if (!meta) {
    throw createError({ statusCode: 404, statusMessage: '附件不存在' })
  }

  const query = getQuery(event)
  const forceDownload = query.download === '1' || query.download === 'true'
  if (forceDownload && meta.kind === 'audio') {
    const [original] = await db.select({
      data: feedAttachmentBlobs.originalData,
      filename: feedAttachmentBlobs.originalFilename
    }).from(feedAttachmentBlobs).where(eq(feedAttachmentBlobs.attachmentId, id))
    if (original?.data && original.filename) {
      setHeader(event, 'Content-Type', 'application/octet-stream')
      setHeader(event, 'Content-Disposition', encodeContentDisposition('attachment', original.filename))
      return toBuffer(original.data)
    }
  }
  const canInline = meta.kind === 'image'
    || meta.kind === 'video'
    || meta.kind === 'audio'
    || meta.mimeType === 'application/pdf'

  const disposition: 'inline' | 'attachment' = !forceDownload && canInline ? 'inline' : 'attachment'

  setHeader(event, 'Content-Type', meta.mimeType)
  setHeader(event, 'Accept-Ranges', 'bytes')
  setHeader(event, 'Cache-Control', 'public, max-age=31536000, immutable')
  setHeader(event, 'Content-Disposition', encodeContentDisposition(disposition, meta.originalName))

  const rangeHeader = getHeader(event, 'range')
  const totalSize = meta.sizeBytes

  if (rangeHeader && totalSize > 0) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim())
    if (!match) {
      setResponseStatus(event, 416)
      setHeader(event, 'Content-Range', `bytes */${totalSize}`)
      return ''
    }

    let start = match[1] ? Number(match[1]) : 0
    let end = match[2] ? Number(match[2]) : totalSize - 1

    if (!match[1] && match[2]) {
      const suffixLen = Number(match[2])
      start = Math.max(totalSize - suffixLen, 0)
      end = totalSize - 1
    }

    if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= totalSize) {
      setResponseStatus(event, 416)
      setHeader(event, 'Content-Range', `bytes */${totalSize}`)
      return ''
    }

    end = Math.min(end, totalSize - 1)
    const chunkLength = end - start + 1

    const result = await getSqliteClient().execute({
      sql: 'SELECT substr(data, ?, ?) AS chunk FROM feed_attachment_blobs WHERE attachment_id = ?',
      args: [start + 1, chunkLength, id]
    })

    const rawChunk = result.rows[0]?.chunk
    if (!rawChunk) {
      throw createError({ statusCode: 404, statusMessage: '附件内容缺失' })
    }

    const chunkBuffer = toBuffer(rawChunk)
    setResponseStatus(event, 206)
    setHeader(event, 'Content-Range', `bytes ${start}-${end}/${totalSize}`)
    setHeader(event, 'Content-Length', chunkBuffer.byteLength)
    return chunkBuffer
  }

  const blobRows = await db
    .select({ data: feedAttachmentBlobs.data })
    .from(feedAttachmentBlobs)
    .where(eq(feedAttachmentBlobs.attachmentId, id))
    .limit(1)

  if (!blobRows[0]?.data) {
    throw createError({ statusCode: 404, statusMessage: '附件内容缺失' })
  }

  const fullBuffer = toBuffer(blobRows[0].data)
  setHeader(event, 'Content-Length', fullBuffer.byteLength)
  return fullBuffer
})
