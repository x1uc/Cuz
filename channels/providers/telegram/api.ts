import { z } from 'zod'
import { ChannelActionError, ChannelNeedsBinding } from '../../types'

export const DEFAULT_TELEGRAM_ORIGIN = 'https://api.telegram.org'
export const MAX_TELEGRAM_TEXT_LENGTH = 4096
export const MAX_TELEGRAM_IMAGE_BYTES = 20 * 1024 * 1024

export function normalizeTelegramOrigin(value?: string): string {
  const trimmed = value?.trim()
  if (!trimmed) return DEFAULT_TELEGRAM_ORIGIN

  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    throw new ChannelActionError(400, '无效的 Telegram API 地址。')
  }

  const isLocalHttp = url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost')
  if (url.protocol !== 'https:' && !isLocalHttp) {
    throw new ChannelActionError(400, 'Telegram API 地址必须使用 HTTPS（本机测试支持 http://127.0.0.1 或 localhost）。')
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new ChannelActionError(400, 'Telegram API 地址不能包含认证信息、查询参数或锚点。')
  }

  const pathname = url.pathname.replace(/\/+$/, '')
  return `${url.origin}${pathname}`
}

const nonEmpty = z.string().trim().min(1)
const safeToken = nonEmpty.refine(val => !/[\s/?#]/.test(val), 'Bot Token 格式无效。')

export const accountSchema = z.object({
  accountId: nonEmpty,
  ownerId: nonEmpty,
  token: safeToken,
  botUsername: z.string().trim().optional(),
  origin: z.string().optional().transform(normalizeTelegramOrigin)
})

export type TelegramAccount = z.infer<typeof accountSchema>

const apiEnvelopeSchema = z.object({
  ok: z.boolean(),
  result: z.unknown().optional(),
  error_code: z.number().optional(),
  description: z.string().optional()
})

const userSchema = z.object({
  id: z.number().int(),
  username: z.string().optional(),
  first_name: z.string().optional()
})

const photoSizeSchema = z.object({
  file_id: z.string().min(1),
  file_size: z.number().optional(),
  width: z.number().optional(),
  height: z.number().optional()
})

const documentSchema = z.object({
  file_id: z.string().min(1),
  file_name: z.string().optional(),
  mime_type: z.string().optional(),
  file_size: z.number().optional()
})

const messageSchema = z.object({
  message_id: z.number().int(),
  date: z.number().int().optional(),
  chat: z.object({
    id: z.union([z.number(), z.string()]),
    type: z.string()
  }),
  from: z.object({
    id: z.union([z.number(), z.string()])
  }).optional(),
  text: z.string().optional(),
  caption: z.string().optional(),
  photo: z.array(photoSizeSchema).optional(),
  document: documentSchema.optional()
})

const updateSchema = z.object({
  update_id: z.number().int(),
  message: messageSchema.optional()
})

const updatesResultSchema = z.array(updateSchema)

const fileResultSchema = z.object({
  file_id: z.string().min(1),
  file_size: z.number().optional(),
  file_path: z.string().min(1).optional()
})

export type TelegramUpdate = z.infer<typeof updateSchema>

export function splitTelegramText(text: string, maxLength = MAX_TELEGRAM_TEXT_LENGTH): string[] {
  if (text.length <= maxLength) return [text]

  const chunks: string[] = []
  let remaining = text
  while (remaining.length > maxLength) {
    let cut = remaining.lastIndexOf('\n', maxLength)
    if (cut < Math.floor(maxLength * 0.5)) {
      cut = maxLength
    }
    const piece = remaining.slice(0, cut).trimEnd()
    chunks.push(piece || remaining.slice(0, maxLength))
    remaining = remaining.slice(piece ? cut : maxLength).replace(/^\n+/, '')
  }
  if (remaining.length > 0) chunks.push(remaining)
  return chunks
}

export function createTelegramClient(fetcher: (url: URL, init: RequestInit) => Promise<Response> = fetch) {
  async function callApi<T>(
    origin: string,
    token: string,
    method: string,
    body: Record<string, unknown> | FormData,
    schema: z.ZodType<T>,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<T> {
    if (/[\s/?#]/.test(token)) {
      throw new ChannelActionError(400, 'Bot Token 格式无效。')
    }

    const isForm = body instanceof FormData
    const response = await fetcher(new URL(`${origin}/bot${token}/${method}`), {
      method: 'POST',
      headers: isForm ? undefined : { 'Content-Type': 'application/json' },
      body: isForm ? body : JSON.stringify(body),
      redirect: 'error',
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
        : AbortSignal.timeout(timeoutMs)
    })

    const raw = await response.text()
    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(raw)
    } catch {
      if (response.status === 401) {
        throw new ChannelNeedsBinding('Telegram Bot Token 已失效，请重新绑定。')
      }
      throw new Error(`Telegram HTTP ${response.status}`)
    }

    const envelope = apiEnvelopeSchema.safeParse(parsedJson)
    if (!envelope.success) {
      if (response.status === 401) {
        throw new ChannelNeedsBinding('Telegram Bot Token 已失效，请重新绑定。')
      }
      throw new Error(`Telegram 返回了无效响应（HTTP ${response.status}）。`)
    }

    if (!envelope.data.ok) {
      if (response.status === 401 || envelope.data.error_code === 401) {
        throw new ChannelNeedsBinding('Telegram Bot Token 已失效，请重新绑定。')
      }
      throw new Error(
        envelope.data.description || `Telegram API 错误 (${envelope.data.error_code ?? response.status})`
      )
    }

    const validated = schema.safeParse(envelope.data.result)
    if (!validated.success) {
      throw new Error(`Telegram ${method} 返回字段不完整。`)
    }
    return validated.data
  }

  return {
    getMe(token: string, origin = DEFAULT_TELEGRAM_ORIGIN, signal?: AbortSignal) {
      return callApi(origin, token, 'getMe', {}, userSchema, 15_000, signal)
    },

    getUpdates(account: TelegramAccount, offset: number | undefined, timeoutSec: number, signal?: AbortSignal) {
      const body: Record<string, unknown> = {
        timeout: timeoutSec,
        allowed_updates: ['message']
      }
      if (offset !== undefined) body.offset = offset
      return callApi(
        account.origin,
        account.token,
        'getUpdates',
        body,
        updatesResultSchema,
        Math.max(15_000, (timeoutSec + 10) * 1000),
        signal
      )
    },

    async sendText(account: TelegramAccount, chatId: string, text: string, signal?: AbortSignal): Promise<string> {
      const chunks = splitTelegramText(text)
      let lastMessageId = ''
      for (const chunk of chunks) {
        const sent = await callApi(
          account.origin,
          account.token,
          'sendMessage',
          { chat_id: chatId, text: chunk },
          messageSchema,
          15_000,
          signal
        )
        lastMessageId = String(sent.message_id)
      }
      return lastMessageId
    },

    async sendPhoto(account: TelegramAccount, chatId: string, image: Buffer, signal?: AbortSignal): Promise<string> {
      if (image.byteLength > MAX_TELEGRAM_IMAGE_BYTES) {
        throw new Error('图片大小超出 Telegram 20MB 限制。')
      }
      const form = new FormData()
      form.set('chat_id', chatId)
      form.set('photo', new Blob([new Uint8Array(image)], { type: 'image/png' }), 'image.png')
      const sent = await callApi(
        account.origin,
        account.token,
        'sendPhoto',
        form,
        messageSchema,
        30_000,
        signal
      )
      return String(sent.message_id)
    },

    async sendTyping(account: TelegramAccount, chatId: string, signal?: AbortSignal): Promise<void> {
      await callApi(
        account.origin,
        account.token,
        'sendChatAction',
        { chat_id: chatId, action: 'typing' },
        z.boolean(),
        5_000,
        signal
      )
    },

    async downloadFile(account: TelegramAccount, fileId: string, signal?: AbortSignal): Promise<Buffer> {
      const fileInfo = await callApi(
        account.origin,
        account.token,
        'getFile',
        { file_id: fileId },
        fileResultSchema,
        15_000,
        signal
      )
      if (!fileInfo.file_path) {
        throw new Error('Telegram 未返回文件路径。')
      }
      if (fileInfo.file_size !== undefined && fileInfo.file_size > MAX_TELEGRAM_IMAGE_BYTES) {
        throw new Error('图片附件超过 20MB 上限。')
      }

      const cleanPath = fileInfo.file_path.replace(/^\/+/, '')
      const response = await fetcher(new URL(`${account.origin}/file/bot${account.token}/${cleanPath}`), {
        method: 'GET',
        redirect: 'error',
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(30_000)])
          : AbortSignal.timeout(30_000)
      })
      if (response.status === 401) {
        throw new ChannelNeedsBinding('Telegram Bot Token 已失效，请重新绑定。')
      }
      if (!response.ok) {
        throw new Error(`Telegram 文件下载失败（HTTP ${response.status}）。`)
      }

      const buf = Buffer.from(await response.arrayBuffer())
      if (buf.byteLength > MAX_TELEGRAM_IMAGE_BYTES) {
        throw new Error('图片附件超过 20MB 上限。')
      }
      return buf
    }
  }
}

export type TelegramClient = ReturnType<typeof createTelegramClient>
