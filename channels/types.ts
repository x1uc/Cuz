export interface IncomingMessage {
  externalId: string
  conversationId: string
  senderId: string
  text: string
  receivedAt: number
}

export interface ChannelMessage extends IncomingMessage {
  replyContext: string
}

export interface MessageChannel {
  id: string
  accountId: string
  receive(cursor: string, signal: AbortSignal): Promise<{
    cursor: string
    messages: ChannelMessage[]
  }>
  reply(message: ChannelMessage, text: string, clientId: string, signal: AbortSignal): Promise<void>
}

export type MessageHandler = (
  message: IncomingMessage & { channelId: string; accountId: string },
  signal: AbortSignal
) => string | null | Promise<string | null>

export class ChannelNeedsBinding extends Error {}
