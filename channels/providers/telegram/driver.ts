import { randomInt } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { z } from 'zod'
import type { ChannelMeta, ChannelStatus } from '../../../shared/channels'
import { openChannelAccountStore, openMessageStore } from '../../store'
import {
  ChannelActionError,
  ChannelNeedsBinding,
  type ChannelDriver,
  type ChannelMessage,
  type MessageChannel,
  type MessageHandler,
  type OutboundMessage
} from '../../types'
import { runChannel } from '../../worker'
import {
  accountSchema,
  createTelegramClient,
  normalizeTelegramOrigin,
  type TelegramAccount,
  type TelegramClient
} from './api'

const TELEGRAM_CHANNEL_ID = 'telegram'
const MAX_MEDIA_PER_MESSAGE = 8

const mediaItemSchema = z.object({
  fileId: z.string().min(1)
})

const telegramActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('bind'),
    token: z.string().trim().min(1, '请填写 Telegram Bot Token。'),
    chatId: z.string().trim().optional(),
    origin: z.string().trim().optional()
  }),
  z.object({ action: z.literal('disconnect') })
])

function formatAccountLabel(account: TelegramAccount): string {
  return account.botUsername ? `@${account.botUsername} (${account.ownerId})` : account.ownerId
}

export function createTelegramChannel(
  account: TelegramAccount,
  client: TelegramClient = createTelegramClient()
): MessageChannel {
  let typing = Promise.resolve()

  return {
    id: TELEGRAM_CHANNEL_ID,
    accountId: account.accountId,

    async receive(cursor, signal) {
      const offset = cursor && /^\d+$/.test(cursor) ? Number(cursor) : undefined
      const updates = await client.getUpdates(account, offset, 30, signal).catch((error) => {
        if (error instanceof Error && error.name === 'TimeoutError') return undefined
        throw error
      })
      if (!updates) return { cursor, messages: [] }

      let nextCursor = cursor
      if (updates.length > 0) {
        const maxUpdateId = Math.max(...updates.map(update => update.update_id))
        nextCursor = String(maxUpdateId + 1)
      }

      const messages: ChannelMessage[] = []
      for (const update of updates) {
        const msg = update.message
        if (!msg || msg.chat.type !== 'private') continue
        const chatId = String(msg.chat.id)
        if (chatId !== account.ownerId) continue

        const text = (msg.text ?? msg.caption ?? '').trim()
        const media: Array<{ fileId: string }> = []
        if (msg.photo && msg.photo.length > 0) {
          const largest = msg.photo[msg.photo.length - 1]
          if (largest) media.push({ fileId: largest.file_id })
        }
        if (msg.document?.mime_type?.startsWith('image/')) {
          media.push({ fileId: msg.document.file_id })
        }

        if (!text && media.length === 0) continue

        messages.push({
          externalId: String(msg.message_id),
          conversationId: chatId,
          senderId: String(msg.from?.id ?? msg.chat.id),
          text,
          receivedAt: msg.date ? msg.date * 1000 : Date.now(),
          replyContext: chatId,
          media: media.length > 0 ? media.slice(0, MAX_MEDIA_PER_MESSAGE) : undefined
        })
      }

      return { cursor: nextCursor, messages }
    },

    async resolveMedia(items, signal) {
      const images: Buffer[] = []
      for (const raw of items.slice(0, MAX_MEDIA_PER_MESSAGE)) {
        const parsed = mediaItemSchema.safeParse(raw)
        if (!parsed.success) continue
        images.push(await client.downloadFile(account, parsed.data.fileId, signal))
      }
      return { images, transcripts: [], recordings: [], missingVoice: false }
    },

    showTyping({ conversationId }, signal) {
      typing = typing.then(async () => {
        while (!signal.aborted) {
          await client.sendTyping(account, conversationId, signal)
          await sleep(4500, undefined, { signal })
        }
      }).catch(() => {
        // Typing indicator is best-effort.
      })
      return typing
    },

    async reply(message, text, _clientId, signal) {
      await client.sendText(account, message.conversationId, text, signal)
    },

    async replyImage(message, image, _clientId, signal) {
      await client.sendPhoto(account, message.conversationId, image, signal)
    }
  }
}

async function loadStoredTelegramAccount(): Promise<TelegramAccount | undefined> {
  const store = await openChannelAccountStore()
  const record = await store.get(TELEGRAM_CHANNEL_ID)
  if (!record) return undefined

  let config: unknown
  try {
    config = JSON.parse(record.configJson)
  } catch {
    throw new Error('数据库中的 Telegram 配置格式无效，请重新绑定。')
  }

  const parsed = accountSchema.safeParse({
    accountId: record.accountId,
    ownerId: record.ownerId,
    ...(typeof config === 'object' && config !== null ? config : {})
  })
  if (!parsed.success) {
    throw new Error('数据库中的 Telegram 凭据格式无效，请重新绑定。')
  }
  return parsed.data
}

async function saveStoredTelegramAccount(account: TelegramAccount): Promise<void> {
  const store = await openChannelAccountStore()
  await store.save({
    channelId: TELEGRAM_CHANNEL_ID,
    accountId: account.accountId,
    ownerId: account.ownerId,
    configJson: JSON.stringify({
      token: account.token,
      origin: account.origin,
      ...(account.botUsername ? { botUsername: account.botUsername } : {})
    })
  })
}

export function createTelegramDriver(
  handleMessage: MessageHandler,
  client: TelegramClient = createTelegramClient()
): ChannelDriver {
  const meta: ChannelMeta = {
    id: TELEGRAM_CHANNEL_ID,
    name: 'Telegram',
    description: '绑定 Telegram Bot，私聊对话操作工作台并接收长期有效的定时提醒推送',
    authMode: 'credentials',
    capabilities: { inbound: true, outbound: true }
  }

  const lifetime = new AbortController()
  let sessionController: AbortController | undefined
  let status: ChannelStatus = { state: 'unbound' }
  let activeAccount: TelegramAccount | undefined
  let worker: Promise<void> | undefined
  let binding: Promise<void> | undefined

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
      message: error instanceof Error ? error.message : 'Telegram 连接失败。'
    }
  }

  function listen(account: TelegramAccount) {
    if (lifetime.signal.aborted) return
    const sessionSignal = createSessionSignal()
    activeAccount = account
    status = { state: 'connected', accountLabel: formatAccountLabel(account) }
    const currentWorker = runChannel(createTelegramChannel(account, client), handleMessage, sessionSignal)
      .catch(error => reportError(error, sessionSignal))
      .finally(() => {
        if (worker === currentWorker) worker = undefined
      })
    worker = currentWorker
  }

  async function startBinding(token: string, origin: string, chatId?: string): Promise<ChannelStatus> {
    if (lifetime.signal.aborted) return status

    let me: Awaited<ReturnType<TelegramClient['getMe']>>
    try {
      me = await client.getMe(token, origin, AbortSignal.any([lifetime.signal, AbortSignal.timeout(15_000)]))
    } catch (error) {
      if (error instanceof ChannelActionError) throw error
      throw new ChannelActionError(400, error instanceof Error ? error.message : 'Telegram Bot Token 验证失败。')
    }

    const accountId = String(me.id)
    const botUsername = me.username

    if (chatId) {
      sessionController?.abort()
      await Promise.allSettled([binding, worker])
      const parsed = accountSchema.safeParse({
        accountId,
        ownerId: chatId,
        token,
        botUsername,
        origin
      })
      if (!parsed.success) {
        throw new ChannelActionError(400, 'Telegram 绑定参数无效。')
      }
      await saveStoredTelegramAccount(parsed.data)
      listen(parsed.data)
      return status
    }

    // Pairing flow: generate a 6-digit code and listen for matching private message.
    sessionController?.abort()
    await Promise.allSettled([binding, worker])
    const sessionSignal = createSessionSignal()
    const pairingSignal = AbortSignal.any([sessionSignal, AbortSignal.timeout(5 * 60_000)])
    const code = String(randomInt(100000, 1000000))
    const botDisplay = botUsername ? `@${botUsername}` : '你的 Bot'
    activeAccount = undefined
    status = {
      state: 'binding',
      detail: `请打开 Telegram 给 ${botDisplay} 发送验证码 ${code} 完成绑定（5 分钟内有效）`
    }

    const tempAccount: TelegramAccount = {
      accountId,
      ownerId: 'pending',
      token,
      botUsername,
      origin
    }

    const currentBinding = (async () => {
      const existing = await client.getUpdates(tempAccount, undefined, 0, pairingSignal)
      let offset = existing.length > 0
        ? Math.max(...existing.map(update => update.update_id)) + 1
        : undefined

      while (!pairingSignal.aborted) {
        const batch = await client.getUpdates(tempAccount, offset, 25, pairingSignal).catch((error) => {
          if (error instanceof Error && error.name === 'TimeoutError' && !pairingSignal.aborted) {
            return []
          }
          throw error
        })
        if (batch.length > 0) {
          offset = Math.max(...batch.map(update => update.update_id)) + 1
        }
        const matched = batch.find(
          update => update.message?.chat.type === 'private' && (update.message.text ?? '').trim() === code
        )
        if (matched?.message) {
          const matchedChatId = String(matched.message.chat.id)
          const account: TelegramAccount = {
            accountId,
            ownerId: matchedChatId,
            token,
            botUsername,
            origin
          }
          const nextCursor = String(matched.update_id + 1)
          const messageStore = await openMessageStore({ id: TELEGRAM_CHANNEL_ID, accountId })
          await messageStore.ingest([], nextCursor)
          await saveStoredTelegramAccount(account)
          await client
            .sendText(account, matchedChatId, '绑定成功！现在可以直接发消息操作工作台了。', pairingSignal)
            .catch(() => {})
          listen(account)
          return
        }
        await sleep(250, undefined, { signal: pairingSignal })
      }
    })().catch((error) => {
      if (lifetime.signal.aborted || sessionSignal.aborted) return
      if (error instanceof Error && error.name === 'TimeoutError') {
        activeAccount = undefined
        status = { state: 'error', message: 'Telegram 配对超时，请重新点击连接。' }
        return
      }
      reportError(error, sessionSignal)
    }).finally(() => {
      if (binding === currentBinding) binding = undefined
    })

    binding = currentBinding
    return status
  }

  async function disconnect() {
    sessionController?.abort()
    await Promise.allSettled([binding, worker])
    sessionController = undefined
    activeAccount = undefined
    const store = await openChannelAccountStore()
    await store.delete(TELEGRAM_CHANNEL_ID)
    status = { state: 'unbound' }
  }

  return {
    meta,

    status() {
      return status
    },

    async start() {
      try {
        const account = await loadStoredTelegramAccount()
        if (account) listen(account)
      } catch (error) {
        reportError(error)
      }
    },

    async handleAction(payload: unknown): Promise<ChannelStatus> {
      const parsed = telegramActionSchema.safeParse(payload)
      if (!parsed.success) {
        const firstIssue = parsed.error.issues[0]?.message
        throw new ChannelActionError(400, firstIssue || '无效的 Telegram 操作参数。')
      }

      if (parsed.data.action === 'disconnect') {
        await disconnect()
        return status
      }

      const origin = normalizeTelegramOrigin(parsed.data.origin)
      const chatId = parsed.data.chatId?.trim() || undefined
      if (chatId && !/^-?\d+$/.test(chatId)) {
        throw new ChannelActionError(400, 'Chat ID 应为数字，或留空使用验证码自动配对。')
      }

      return await startBinding(parsed.data.token, origin, chatId)
    },

    async send(message: OutboundMessage, signal: AbortSignal) {
      if (!activeAccount || status.state !== 'connected') {
        throw new Error('Telegram 尚未绑定，无法发送消息。')
      }

      const account = activeAccount
      const sendSignal = AbortSignal.any([sessionController?.signal ?? lifetime.signal, signal])
      const recipient = message.recipient || account.ownerId

      let textSent = false
      let clientId = ''
      try {
        clientId = await client.sendText(account, recipient, message.text, sendSignal)
        textSent = true
        if (message.image) {
          sendSignal.throwIfAborted()
          const image = await message.image()
          await client.sendPhoto(account, recipient, image, sendSignal)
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
      lifetime.abort()
      sessionController?.abort()
      await Promise.allSettled([binding, worker])
    }
  }
}
