import { randomUUID } from 'node:crypto'

export interface ChannelFile {
  filename: string
  data: Buffer
  transcript?: string
  original?: { data: Buffer; filename: string }
}

interface MediaContext {
  session: string
  files: ChannelFile[]
  missingVoice: boolean
}

const active = new Map<string, MediaContext>()
const recent = new Map<string, MediaContext>()

// Only the current Pi process gets a live request token. A remembered ID
// alone cannot retrieve another conversation's files.
export function openMediaTurn(session: string, files: ChannelFile[], missingVoice = false) {
  const token = randomUUID()
  const context = { session, files, missingVoice }
  active.set(token, context)
  let mediaId: string | undefined
  if (files.length) {
    const id = randomUUID()
    mediaId = id
    recent.set(id, context)
    setTimeout(() => recent.delete(id), 30 * 60_000).unref()
  }
  return { token, mediaId, close: () => active.delete(token) }
}

export function timelineFiles(token: string | undefined, mediaId?: string) {
  const turn = token ? active.get(token) : undefined
  if (token && !turn) throw new Error('当前消息已失效，请重新发送。')
  if (!mediaId) return turn
  const previous = recent.get(mediaId)
  if (!turn || !previous || previous.session !== turn.session) {
    throw new Error('该附件已过期或不属于本次会话，请重新发送。')
  }
  if (previous === turn) return turn
  return {
    files: [...previous.files, ...turn.files],
    missingVoice: previous.missingVoice || turn.missingVoice
  }
}
