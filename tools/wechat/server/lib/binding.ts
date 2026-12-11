import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { accountSchema, type IlinkClient, type WechatAccount } from './ilink'

export async function readAccount(path: string): Promise<WechatAccount | undefined> {
  const contents = await readFile(path, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return undefined
    throw error
  })
  if (contents === undefined) return undefined
  try {
    return accountSchema.parse(JSON.parse(contents))
  } catch {
    throw new Error('微信凭据文件格式有误。请用 login 重新绑定。')
  }
}

export async function saveAccount(path: string, account: WechatAccount) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const temp = `${path}.${randomUUID()}.tmp`
  await writeFile(temp, JSON.stringify(account), { mode: 0o600, flag: 'wx' })
  try {
    await rename(temp, path)
  } finally {
    await rm(temp, { force: true })
  }
}

export async function bindWechat(
  client: IlinkClient,
  ui: { showQr(content: string): void; readPin(signal: AbortSignal): Promise<string> },
  signal: AbortSignal
): Promise<WechatAccount> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const qr = await client.getQrCode(signal)
    ui.showQr(qr.qrcode_img_content)
    const pollSignal = AbortSignal.any([signal, AbortSignal.timeout(180_000)])
    let redirectHost: string | undefined
    let pin: string | undefined
    while (!pollSignal.aborted) {
      const result = await client.getQrStatus(qr.qrcode, pin, redirectHost, pollSignal).catch(error => {
        if (pollSignal.aborted) return undefined
        if (error instanceof TypeError || (error instanceof Error && error.name === 'TimeoutError')) return undefined
        throw error
      })
      if (pollSignal.aborted) break
      const status = result?.status ?? 'wait'
      if (status.includes('need_verifycode')) {
        pin = await ui.readPin(pollSignal).catch(error => {
          if (pollSignal.aborted) return undefined
          throw error
        })
      } else if (status === 'confirmed') {
        return accountSchema.parse({
          accountId: result?.ilink_bot_id,
          ownerId: result?.ilink_user_id,
          token: result?.bot_token,
          origin: result?.baseurl
        })
      } else if (status === 'scaned_but_redirect') {
        redirectHost = result?.redirect_host ?? redirectHost
      } else if (status === 'scaned') {
        pin = undefined
      } else if (status === 'binded_redirect') {
        throw new Error('微信没有发放新凭据。请在微信中解除原绑定后重试。')
      } else if (status === 'expired' || status === 'verify_code_blocked') {
        break
      } else if (status !== 'wait') {
        throw new Error('微信返回了当前客户端无法处理的绑定状态。')
      }
      await sleep(500, undefined, { signal })
    }
    signal.throwIfAborted()
  }
  throw new Error('扫码绑定超时。请重新运行 login。')
}
