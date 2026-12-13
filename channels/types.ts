import type { ChannelFile } from './attachments'
import type { ChannelMeta, ChannelStatus } from '../shared/channels'

export interface VoiceRecording {
  wav: Buffer
  original: Buffer
  filename: string
  transcript: string
}

export interface IncomingMessage {
  externalId: string
  conversationId: string
  senderId: string
  text: string
  receivedAt: number
  images?: Buffer[]
  recordings?: VoiceRecording[]
  missingVoice?: boolean
}

export interface ChannelMessage extends IncomingMessage {
  replyContext: string
  media?: unknown[]
}

export interface MessageChannel {
  id: string
  accountId: string
  receive(cursor: string, signal: AbortSignal): Promise<{
    cursor: string
    messages: ChannelMessage[]
  }>
  showTyping?(message: ChannelMessage, signal: AbortSignal): Promise<void>
  resolveMedia?(items: unknown[], signal: AbortSignal): Promise<{ images: Buffer[]; transcripts: string[]; recordings: VoiceRecording[]; missingVoice: boolean }>
  reply(message: ChannelMessage, text: string, clientId: string, signal: AbortSignal): Promise<void>
  replyImage?(message: ChannelMessage, image: Buffer, clientId: string, signal: AbortSignal): Promise<void>
}

export interface ReplyImageAttachment {
  render: () => Promise<Buffer>
  imageOnly?: boolean
}

export interface ReplyContext {
  files: ChannelFile[]
  missingVoice: boolean
  interrupt: AbortSignal
  replyImage?: ReplyImageAttachment
}

export type MessageHandler = (
  message: IncomingMessage & { channelId: string; accountId: string },
  signal: AbortSignal,
  context?: ReplyContext
) => string | null | Promise<string | null>

export class ChannelNeedsBinding extends Error {}

export class ChannelActionError extends Error {
  readonly statusCode: number

  constructor(statusCode: number, message: string) {
    super(message)
    this.statusCode = statusCode
  }
}

export interface OutboundMessage {
  /** Render only after the text has been accepted by an image-capable channel. */
  image?: () => Promise<Buffer>
  text: string
  source?: string
  dedupeKey?: string
  recipient?: string
}

export interface SendChannelMessageInput extends OutboundMessage {
  target?: 'default' | 'all' | string | string[]
  timeoutMs?: number
  signal?: AbortSignal
}

export interface ChannelDriver {
  readonly meta: ChannelMeta
  status(): ChannelStatus
  start(): Promise<void>
  close(): Promise<void>
  handleAction?(payload: unknown): Promise<ChannelStatus> | ChannelStatus
  send?(message: OutboundMessage, signal: AbortSignal): Promise<{ clientId: string; imageError?: string }>
}
