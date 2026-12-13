import { randomUUID } from 'node:crypto'
import type { ReplyContext } from './types'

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
  interrupt?: AbortSignal
  timelineReply?: string
  replyImage?: () => Promise<Buffer>
}

const active = new Map<string, MediaContext>()
const recent = new Map<string, MediaContext>()

// Only the current Pi process gets a live request token. A remembered ID
// alone cannot retrieve another conversation's files.
export function openMediaTurn(session: string, files: ChannelFile[], missingVoice = false, pending?: ReplyContext) {
  const token = randomUUID()
  const context: MediaContext = {
    session, files: pending ? [...pending.files, ...files] : files,
    missingVoice: missingVoice || !!pending?.missingVoice,
    interrupt: pending?.interrupt
  }
  if (pending) {
    pending.files = context.files
    pending.missingVoice = context.missingVoice
  }
  active.set(token, context)
  let mediaId: string | undefined
  if (files.length) {
    const id = randomUUID()
    mediaId = id
    recent.set(id, { session, files, missingVoice })
    setTimeout(() => recent.delete(id), 30 * 60_000).unref()
  }
  return {
    token,
    mediaId,
    get timelineReply() { return context.timelineReply },
    get replyImage() { return context.replyImage },
    close: () => active.delete(token)
  }
}

export function attachReplyImage(token: string | undefined, image: () => Promise<Buffer>) {
  if (!token) return
  const turn = active.get(token)
  if (turn) turn.replyImage = image
}

export function confirmTimelineSave(token: string, missingVoice: boolean) {
  const turn = active.get(token)
  if (!turn) return
  turn.timelineReply = missingVoice ? '已保存到 Timeline，但未能附上原音。' : '已保存到 Timeline。'
}

export function acceptsToolCall(token: string) {
  const turn = active.get(token)
  return !!turn && !turn.interrupt?.aborted
}

export function timelineFiles(token: string | undefined, mediaId?: string) {
  const turn = token ? active.get(token) : undefined
  if (token && !turn) throw new Error('当前消息已失效，请重新发送。')
  if (!mediaId) return turn
  const previous = recent.get(mediaId)
  if (!turn || !previous || previous.session !== turn.session) {
    throw new Error('该附件已过期或不属于本次会话，请重新发送。')
  }
  if (previous.files.every(file => turn.files.includes(file))) return turn
  return {
    files: [...previous.files, ...turn.files],
    missingVoice: previous.missingVoice || turn.missingVoice
  }
}
