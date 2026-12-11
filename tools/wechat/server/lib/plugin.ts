import { z } from 'zod'
import type { MessageChannel } from '../../../../channels/types'
import { createIlinkClient, type WechatAccount } from './ilink'

const incoming = z.object({
  message_id: z.string().min(1),
  message_type: z.literal(1),
  from_user_id: z.string(),
  group_id: z.string().optional(),
  create_time_ms: z.number().int().positive().optional(),
  context_token: z.string().optional(),
  item_list: z.array(z.unknown())
})
const textItem = z.object({ type: z.literal(1), text_item: z.object({ text: z.string() }) })

export function createWechatChannel(account: WechatAccount, client = createIlinkClient()): MessageChannel {
  let pollTimeout = 40_000

  return {
    id: 'wechat',
    accountId: account.accountId,
    async receive(cursor, signal) {
      const batch = await client.getUpdates(account, cursor, pollTimeout, signal).catch(error => {
        if (error instanceof Error && error.name === 'TimeoutError') return undefined
        throw error
      })
      if (!batch) return { cursor, messages: [] }
      if (batch.longpolling_timeout_ms) {
        pollTimeout = Math.min(120_000, Math.max(5_000, batch.longpolling_timeout_ms + 2_000))
      }
      const messages = (batch.msgs ?? []).flatMap(raw => {
        const parsed = incoming.safeParse(raw)
        if (!parsed.success || parsed.data.group_id || parsed.data.from_user_id !== account.ownerId) return []
        const message = parsed.data
        const text = message.item_list.flatMap(item => {
          const parsedItem = textItem.safeParse(item)
          return parsedItem.success ? [parsedItem.data.text_item.text] : []
        }).join('\n')
        if (!text.trim()) return []
        return [{
          externalId: message.message_id,
          conversationId: message.from_user_id,
          senderId: message.from_user_id,
          text,
          receivedAt: message.create_time_ms ?? Date.now(),
          replyContext: message.context_token ?? ''
        }]
      })
      return { cursor: batch.get_updates_buf ?? cursor, messages }
    },
    async reply(message, text, clientId, signal) {
      await client.sendText(account, message.senderId, message.replyContext, text, clientId, signal)
    }
  }
}
