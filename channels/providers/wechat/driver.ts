import { createHash, randomBytes } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { renderSVG } from 'uqr'
import { z } from 'zod'
import type { ChannelMeta, ChannelStatus } from '../../../shared/channels'
import { openChannelAccountStore, openMessageStore } from '../../store'
import {
  ChannelActionError,
  ChannelNeedsBinding,
  type ChannelDriver,
  type MessageChannel,
  type MessageHandler,
  type OutboundMessage
} from '../../types'
import { runChannel } from '../../worker'
import { bindWechat } from './binding'
import { accountSchema, createIlinkClient, type IlinkClient, type WechatAccount } from './ilink'
import { parseItems } from './media'

const WECHAT_CHANNEL_ID = 'wechat'

const incoming = z.object({
  message_id: z.string().min(1),
  message_type: z.literal(1),
  from_user_id: z.string(),
  group_id: z.string().optional(),
  create_time_ms: z.number().int().positive().optional(),
  context_token: z.string().optional(),
  item_list: z.array(z.unknown())
})

const wechatActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('bind') }),
  z.object({ action: z.literal('pin'), pin: z.string().regex(/^\d{1,12}$/) }),
  z.object({ action: z.literal('disconnect') })
])

export function createWechatChannel(account: WechatAccount, client = createIlinkClient()): MessageChannel {
  let pollTimeout = 40_000
  // This channel accepts a single owner's private chat. Finish the old cancel before starting again.
  let typing = Promise.resolve()

  return {
    id: WECHAT_CHANNEL_ID,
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
        const { text, media } = parseItems(message.item_list)
        if (!text.trim() && !media) return []
        return [{
          media,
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
    resolveMedia: client.resolveMedia,
    showTyping({ senderId, replyContext }, signal) {
      typing = typing.then(async () => {
        if (signal.aborted) return
        const ticket = await client.getTypingTicket(account, senderId, replyContext, signal)
        if (!ticket || signal.aborted) return
        try {
          while (!signal.aborted) {
            await client.sendTyping(account, senderId, ticket, true)
            await sleep(5000, undefined, { signal })
          }
        } finally {
          await client.sendTyping(account, senderId, ticket, false)
        }
      }).catch(() => {
        // Typing is best-effort, including when the client has no typing ticket.
      })
      return typing
    },
    async reply(message, text, clientId, signal) {
      await client.sendText(account, message.senderId, message.replyContext, text, clientId, signal)
    },
    async replyImage(message, image, clientId, signal) {
      await client.sendImage(account, message.senderId, message.replyContext, image, clientId, signal)
    }
  }
}

async function loadStoredWechatAccount(): Promise<WechatAccount | undefined> {
  const store = await openChannelAccountStore()
  const record = await store.get(WECHAT_CHANNEL_ID)
  if (!record) return undefined

  let config: unknown
  try {
    config = JSON.parse(record.configJson)
  } catch {
    throw new Error('数据库中的微信配置格式无效，请重新扫码绑定。')
  }

  const parsed = accountSchema.safeParse({
    accountId: record.accountId,
    ownerId: record.ownerId,
    ...(typeof config === 'object' && config !== null ? config : {})
  })
  if (!parsed.success) {
    throw new Error('数据库中的微信凭据格式无效，请重新扫码绑定。')
  }
  return parsed.data
}

async function saveStoredWechatAccount(account: WechatAccount): Promise<void> {
  const store = await openChannelAccountStore()
  await store.save({
    channelId: WECHAT_CHANNEL_ID,
    accountId: account.accountId,
    ownerId: account.ownerId,
    configJson: JSON.stringify({ token: account.token, origin: account.origin })
  })
}

export function createWechatDriver(
  handleMessage: MessageHandler,
  client: IlinkClient = createIlinkClient()
): ChannelDriver {
  const meta: ChannelMeta = {
    id: WECHAT_CHANNEL_ID,
    name: '微信',
    description: '扫码绑定微信 ClawBot，收发私聊消息并接收工作台工具主动推送',
    authMode: 'qr',
    capabilities: { inbound: true, outbound: true }
  }

  const lifetime = new AbortController()
  let sessionController: AbortController | undefined
  let status: ChannelStatus = { state: 'unbound' }
  let activeAccount: WechatAccount | undefined
  let worker: Promise<void> | undefined
  let binding: Promise<void> | undefined
  let submitPin: ((pin: string) => void) | undefined

  function createSessionSignal(): AbortSignal {
    sessionController?.abort()
    sessionController = new AbortController()
    return AbortSignal.any([lifetime.signal, sessionController.signal])
  }

  function reportError(error: unknown, sessionSignal?: AbortSignal) {
    if (lifetime.signal.aborted || sessionSignal?.aborted) return
    activeAccount = undefined
    status = {
      state: 'error',
      message: error instanceof Error ? error.message : '微信连接失败。'
    }
  }

  function listen(account: WechatAccount) {
    if (lifetime.signal.aborted) return
    const sessionSignal = createSessionSignal()
    activeAccount = account
    status = { state: 'connected', accountLabel: account.ownerId }
    const currentWorker = runChannel(createWechatChannel(account, client), handleMessage, sessionSignal)
      .catch(error => reportError(error, sessionSignal))
      .finally(() => {
        if (worker === currentWorker) worker = undefined
      })
    worker = currentWorker
  }

  function startBinding() {
    if (lifetime.signal.aborted || binding || status.state === 'connected') return
    const sessionSignal = createSessionSignal()
    activeAccount = undefined
    status = { state: 'binding', needsPin: false }

    const currentBinding = bindWechat(client, {
      showQr(content) {
        if (sessionSignal.aborted) return
        const image = renderSVG(content, { border: 4 })
        const qrImage = `data:image/svg+xml;base64,${Buffer.from(image).toString('base64')}`
        status = { state: 'binding', qrImage, needsPin: false }
      },
      async readPin(pinSignal) {
        if (status.state !== 'binding') throw new Error('绑定已结束，请重新扫码。')
        status = { ...status, needsPin: true }
        pinSignal.throwIfAborted()
        let onAbort!: () => void
        try {
          return await new Promise<string>((resolve, reject) => {
            onAbort = () => reject(pinSignal.reason)
            pinSignal.addEventListener('abort', onAbort, { once: true })
            submitPin = resolve
          })
        } finally {
          submitPin = undefined
          pinSignal.removeEventListener('abort', onAbort)
          if (status.state === 'binding') status = { ...status, needsPin: false }
        }
      }
    }, sessionSignal).then(async account => {
      await saveStoredWechatAccount(account)
      listen(account)
    }).catch(error => reportError(error, sessionSignal)).finally(() => {
      if (binding === currentBinding) binding = undefined
    })

    binding = currentBinding
  }

  async function disconnect() {
    submitPin = undefined
    sessionController?.abort()
    await Promise.allSettled([binding, worker])
    sessionController = undefined
    activeAccount = undefined
    const store = await openChannelAccountStore()
    await store.delete(WECHAT_CHANNEL_ID)
    status = { state: 'unbound' }
  }

  return {
    meta,

    status() {
      return status
    },

    async start() {
      try {
        const account = await loadStoredWechatAccount()
        if (account) listen(account)
      } catch (error) {
        reportError(error)
      }
    },

    async handleAction(payload: unknown): Promise<ChannelStatus> {
      const parsed = wechatActionSchema.safeParse(payload)
      if (!parsed.success) {
        throw new ChannelActionError(400, '无效的微信操作参数。')
      }

      if (parsed.data.action === 'bind') {
        startBinding()
        return status
      }

      if (parsed.data.action === 'pin') {
        if (!submitPin) {
          throw new ChannelActionError(409, '微信当前未在等待验证码。')
        }
        const submit = submitPin
        submitPin = undefined
        submit(parsed.data.pin)
        return status
      }

      await disconnect()
      return status
    },

    async send(message: OutboundMessage, signal: AbortSignal) {
      if (!activeAccount || status.state !== 'connected') {
        throw new Error('微信尚未绑定，无法发送消息。')
      }

      const account = activeAccount
      const sendSignal = AbortSignal.any([sessionController?.signal ?? lifetime.signal, signal])
      const recipient = message.recipient || account.ownerId
      const store = await openMessageStore({ id: WECHAT_CHANNEL_ID, accountId: account.accountId })
      const context = await store.latestReplyContext(recipient)
      const clientId = message.dedupeKey
        ? `cindypivot-out-${createHash('sha256').update(JSON.stringify([WECHAT_CHANNEL_ID, account.accountId, recipient, message.dedupeKey])).digest('hex').slice(0, 32)}`
        : `cindypivot-out-${randomBytes(16).toString('hex')}`

      let textSent = false
      try {
        await client.sendText(account, recipient, context, message.text, clientId, sendSignal)
        textSent = true
        if (message.image) {
          sendSignal.throwIfAborted()
          const image = await message.image()
          await client.sendImage(account, recipient, context, image, clientId + '-image', sendSignal)
        }
        return { clientId }
      } catch (error) {
        if (error instanceof ChannelNeedsBinding && activeAccount === account) {
          activeAccount = undefined
          sessionController?.abort()
          status = { state: 'error', message: error.message }
        }
        if (textSent) {
          return { clientId, imageError: error instanceof Error ? error.message : '图片发送失败' }
        }
        throw error
      }
    },

    async close() {
      submitPin = undefined
      lifetime.abort()
      sessionController?.abort()
      await Promise.allSettled([binding, worker])
    }
  }
}
