import { createHash } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { openMessageStore } from './store'
import { ChannelNeedsBinding, type MessageChannel, type MessageHandler } from './types'

export async function runChannel(
  channel: MessageChannel,
  handleMessage: MessageHandler,
  signal: AbortSignal,
  logger: Pick<Console, 'warn'> = console
) {
  const store = await openMessageStore(channel)
  let retryDelay = 1000

  while (!signal.aborted) {
    try {
      const pending = await store.nextPending()
      if (pending) {
        const { channelId, accountId, conversationId, externalId, senderId, text, receivedAt } = pending
        let reply = pending.replyText
        if (reply === null) {
          let attachments
          if (pending.media) {
            try {
              if (!channel.resolveMedia) throw new Error('渠道无法解析附件')
              attachments = await channel.resolveMedia(pending.media, signal)
            } catch (error) {
              signal.throwIfAborted()
              logger.warn(`[${channel.id}] 附件处理失败`, error instanceof Error ? error.name : '')
              reply = '图片或语音解析失败，请重新发送，或改用文字。'
              await store.saveReply(pending.id, reply)
            }
          }
          if (reply === null) {
            // A handler may write through MCP before returning its reply.
            await store.saveReply(pending.id, '消息处理在回复前中断。如果请求涉及写入，请先在工作台确认结果。')
            reply = await handleMessage({
              channelId, accountId, conversationId, externalId, senderId, receivedAt,
              text: [text, ...(attachments?.transcripts ?? [])].filter(Boolean).join('\n'),
              images: attachments?.images,
              recordings: attachments?.recordings,
              missingVoice: attachments?.missingVoice
            }, signal)
            if (reply !== null) await store.saveReply(pending.id, reply)
          }
        }
        if (reply !== null) {
          const key = JSON.stringify([channelId, accountId, conversationId, externalId])
          const clientId = `cindypivot-${createHash('sha256').update(key).digest('hex').slice(0, 32)}`
          await channel.reply({ ...pending, media: undefined }, reply, clientId, signal)
        }
        await store.complete(pending.id, reply)
      } else {
        const cursor = await store.cursor()
        const batch = await channel.receive(cursor, signal)
        if (batch.messages.length || cursor !== batch.cursor) {
          await store.ingest(batch.messages, batch.cursor)
        } else {
          await sleep(250, undefined, { signal })
        }
      }
      retryDelay = 1000
    } catch (error) {
      if (signal.aborted) break
      if (error instanceof ChannelNeedsBinding) throw error
      logger.warn(`[${channel.id}] 处理失败，${retryDelay / 1000} 秒后重试。`, error instanceof Error ? error.message : '')
      try {
        await sleep(retryDelay, undefined, { signal })
      } catch (error) {
        if (signal.aborted) break
        throw error
      }
      retryDelay = Math.min(retryDelay * 2, 30_000)
    }
  }
}
