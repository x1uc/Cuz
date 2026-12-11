import { randomBytes } from 'node:crypto'
import { isLosslessNumber, parse } from 'lossless-json'
import { z } from 'zod'
import { ChannelNeedsBinding } from '../../../../channels/types'

const defaultOrigin = 'https://ilinkai.weixin.qq.com'
const protocolVersion = [3, 0, 1] as const
const baseInfo = {
  channel_version: `${protocolVersion.join('.')}/cindypivot`,
  bot_agent: 'CindyPivot'
}

function wechatOrigin(value: string): string {
  const url = new URL(value)
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.weixin.qq.com')
    || url.username || url.password || url.port || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('iLink 返回了无效的微信服务地址。')
  }
  return url.origin
}

const nonEmpty = z.string().min(1)
export const accountSchema = z.object({
  accountId: nonEmpty,
  ownerId: nonEmpty,
  token: nonEmpty,
  origin: nonEmpty.transform(wechatOrigin)
})
export type WechatAccount = z.infer<typeof accountSchema>

const codes = z.object({ ret: z.number().optional(), errcode: z.number().optional() })
const qrCode = codes.extend({ qrcode: nonEmpty, qrcode_img_content: nonEmpty })
const qrStatus = codes.extend({
  status: nonEmpty,
  bot_token: nonEmpty.optional(),
  ilink_bot_id: nonEmpty.optional(),
  ilink_user_id: nonEmpty.optional(),
  baseurl: nonEmpty.optional(),
  redirect_host: nonEmpty.optional()
})
const updates = codes.extend({
  msgs: z.array(z.unknown()).optional(),
  get_updates_buf: z.string().optional(),
  longpolling_timeout_ms: z.number().positive().optional()
})

export function createIlinkClient(fetcher: (url: URL, init: RequestInit) => Promise<Response> = fetch) {
  async function request<T extends z.infer<typeof codes>>(
    path: string,
    schema: z.ZodType<T>,
    { origin = defaultOrigin, token, body, timeout = 15_000, signal }: {
      origin?: string; token?: string; body?: object; timeout?: number; signal: AbortSignal
    }
  ): Promise<T> {
    const headers = new Headers({
      'iLink-App-Id': 'bot',
      'iLink-App-ClientVersion': String((protocolVersion[0] << 16) | (protocolVersion[1] << 8) | protocolVersion[2])
    })
    if (body) {
      headers.set('Content-Type', 'application/json')
      headers.set('AuthorizationType', 'ilink_bot_token')
      headers.set('X-WECHAT-UIN', Buffer.from(String(randomBytes(4).readUInt32BE())).toString('base64'))
    }
    if (token) headers.set('Authorization', `Bearer ${token}`)
    const response = await fetcher(new URL(path, origin), {
      headers,
      method: body ? 'POST' : 'GET',
      body: body && JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)])
    })
    if (token && response.status === 401) throw new ChannelNeedsBinding('微信凭据已失效，请重新扫码绑定。')
    if (!response.ok) throw new Error(`iLink HTTP ${response.status}`)
    const raw = await response.text()
    let payload: unknown
    try {
      payload = parse(raw, (key, value) => {
        if (!isLosslessNumber(value)) return value
        return key === 'message_id' ? value.toString() : Number(value.toString())
      })
    } catch {
      throw new Error('iLink 返回了无效的 JSON。')
    }
    const result = schema.safeParse(payload)
    if (!result.success) {
      // Parse error codes separately so status responses can still report protocol errors.
      const error = codes.safeParse(payload)
      if (error.success) checkCodes(error.data, Boolean(token))
      throw new Error('iLink 响应缺少所需字段。')
    }
    checkCodes(result.data, Boolean(token))
    return result.data
  }

  return {
    getQrCode(signal: AbortSignal) {
      return request('/ilink/bot/get_bot_qrcode?bot_type=3', qrCode, {
        body: { local_token_list: [] }, signal
      })
    },
    getQrStatus(qrcode: string, pin: string | undefined, origin: string | undefined, signal: AbortSignal) {
      const query = new URLSearchParams({ qrcode })
      if (pin) query.set('verify_code', pin)
      return request(`/ilink/bot/get_qrcode_status?${query}`, qrStatus, {
        origin: origin && wechatOrigin(`https://${origin}`), timeout: 35_000, signal
      })
    },
    getUpdates(account: WechatAccount, cursor: string, timeout: number, signal: AbortSignal) {
      return request('/ilink/bot/getupdates', updates, {
        ...account, body: { get_updates_buf: cursor, base_info: baseInfo }, timeout, signal
      })
    },
    sendText(account: WechatAccount, recipient: string, context: string, text: string, clientId: string, signal: AbortSignal) {
      return request('/ilink/bot/sendmessage', codes, {
        ...account,
        signal,
        body: {
          msg: {
            from_user_id: '',
            to_user_id: recipient,
            client_id: clientId,
            message_type: 2,
            message_state: 2,
            context_token: context || undefined,
            item_list: [{ type: 1, text_item: { text } }]
          },
          base_info: baseInfo
        }
      })
    }
  }
}

function checkCodes(response: z.infer<typeof codes>, authenticated: boolean) {
  if (authenticated && (response.errcode === -14 || response.ret === -14)) {
    throw new ChannelNeedsBinding('微信会话已失效，请重新扫码绑定。')
  }
  const error = response.errcode || response.ret
  if (error) throw new Error(`iLink 请求失败（${error}）。`)
}

export type IlinkClient = ReturnType<typeof createIlinkClient>
