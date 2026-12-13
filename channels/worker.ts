import { createHash } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { openMessageStore } from './store'
import { ChannelNeedsBinding, type MessageChannel, type MessageHandler, type ReplyContext } from './types'

export async function runChannel(
  channel: MessageChannel,
  handleMessage: MessageHandler,
  lifetime: AbortSignal,
  logger: Pick<Console, 'warn'> = console
) {
  const store = await openMessageStore(channel)
  type Row = Awaited<ReturnType<typeof store.pending>>[number]
  type Chat = { inbox: Row[]; interrupt: AbortController; work?: Promise<void>; typing?: AbortController }
  const chats = new Map<string, Chat>()
  const stop = new AbortController()
  const signal = AbortSignal.any([lifetime, stop.signal])

  async function retry<T>(operation: () => Promise<T>): Promise<T> {
    let delay = 1000
    while (true) {
      signal.throwIfAborted()
      try {
        return await operation()
      } catch (error) {
        if (error instanceof ChannelNeedsBinding) throw error
        signal.throwIfAborted()
        logger.warn(`[${channel.id}] 处理失败，${delay / 1000} 秒后重试。`, error instanceof Error ? error.message : '')
        await sleep(delay, undefined, { signal })
        delay = Math.min(delay * 2, 30_000)
      }
    }
  }

  async function drain(id: string, chat: Chat) {
    let context: ReplyContext = { files: [], missingVoice: false, interrupt: chat.interrupt.signal }
    while (chat.inbox.length) {
      const row = chat.inbox[0]!
      const { channelId, accountId, conversationId, externalId, senderId, text, receivedAt } = row
      const interrupt = chat.interrupt = new AbortController()
      if (chat.inbox.length > 1) interrupt.abort()
      context.interrupt = interrupt.signal
      let reply = row.replyText
      if (reply === null) {
        if (channel.showTyping && !chat.typing) {
          chat.typing = new AbortController()
          const status = channel.showTyping({ ...row, media: undefined }, AbortSignal.any([signal, chat.typing.signal]))
          void status.catch(() => {})
        }
        let attachments
        if (row.media) {
          try {
            if (!channel.resolveMedia) throw new Error('渠道无法解析附件')
            attachments = await channel.resolveMedia(row.media, signal)
          } catch (error) {
            signal.throwIfAborted()
            logger.warn(`[${channel.id}] 附件处理失败`, error instanceof Error ? error.name : '')
            reply = '图片或语音解析失败，请重新发送，或改用文字。'
          }
        }
        if (reply === null) {
          // After a crash never replay a prompt that may have performed a write.
          const fallback = '消息处理在回复前中断。如果请求涉及写入，请先在工作台确认结果。'
          await retry(() => store.saveReply(row.id, fallback))
          context.replyImage = undefined
          try {
            reply = await handleMessage({
              channelId, accountId, conversationId, externalId, senderId, receivedAt,
              text: [text, ...(attachments?.transcripts ?? [])].filter(Boolean).join('\n'),
              images: attachments?.images, recordings: attachments?.recordings, missingVoice: attachments?.missingVoice
            }, signal, context)
          } catch (error) {
            signal.throwIfAborted()
            if (error instanceof ChannelNeedsBinding) throw error
            reply = fallback
          }
        }
        signal.throwIfAborted()
        if (reply !== null && !interrupt.signal.aborted) {
          const result = reply
          await retry(() => store.saveReply(row.id, result))
        }
        if (interrupt.signal.aborted) reply = null
      }
      if (!interrupt.signal.aborted) {
        chat.typing?.abort()
        chat.typing = undefined
      }
      if (reply !== null) {
        const key = JSON.stringify([channelId, accountId, conversationId, externalId])
        const clientId = `cindypivot-${createHash('sha256').update(key).digest('hex').slice(0, 32)}`
        const result = reply
        const replyImage = context.replyImage
        let imageSent = false

        if (replyImage?.imageOnly && channel.replyImage) {
          try {
            const image = await replyImage.render()
            await channel.replyImage({ ...row, media: undefined }, image, `${clientId}-image`, signal)
            imageSent = true
          } catch (error) {
            if (error instanceof ChannelNeedsBinding) throw error
            signal.throwIfAborted()
            logger.warn(`[${channel.id}] 回复图片发送失败，已降级发送文字。`, error instanceof Error ? error.message : '')
          }
        }

        if (!imageSent) {
          await retry(() => channel.reply({ ...row, media: undefined }, result, clientId, signal))
          if (replyImage && !replyImage.imageOnly && channel.replyImage) {
            try {
              const image = await replyImage.render()
              await channel.replyImage({ ...row, media: undefined }, image, `${clientId}-image`, signal)
            } catch (error) {
              if (error instanceof ChannelNeedsBinding) throw error
              signal.throwIfAborted()
              logger.warn(`[${channel.id}] 回复图片发送失败。`, error instanceof Error ? error.message : '')
            }
          }
        }
        context = { files: [], missingVoice: false, interrupt: interrupt.signal }
      }
      await retry(() => store.complete(row.id, reply))
      chat.inbox.shift()
    }
    chats.delete(id)
  }

  function dispatch(rows: Row[]) {
    for (const row of rows) {
      const id = row.conversationId
      const existing = chats.get(id)
      if (existing) {
        existing.inbox.push(row)
        existing.interrupt.abort()
        continue
      }
      const chat: Chat = { inbox: [row], interrupt: new AbortController() }
      chats.set(id, chat)
      chat.work = drain(id, chat).catch(error => stop.abort(error))
    }
  }

  try {
    dispatch(await retry(() => store.pending()))
    while (!signal.aborted) {
      const cursor = await retry(() => store.cursor())
      const batch = await retry(() => channel.receive(cursor, signal))
      if (batch.messages.length || cursor !== batch.cursor) {
        const inserted = await retry(() => store.ingest(batch.messages, batch.cursor))
        dispatch(inserted)
        if (inserted.length || cursor !== batch.cursor) continue
      }
      await sleep(250, undefined, { signal })
    }
  } catch (error) {
    if (!signal.aborted) throw error
  } finally {
    if (!signal.aborted) stop.abort()
    await Promise.all([...chats.values()].map(chat => chat.work))
  }
  if (!lifetime.aborted && stop.signal.aborted) throw stop.signal.reason
}
