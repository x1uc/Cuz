import { renderSVG } from 'uqr'
import { handlePiMessage } from '../../../../channels/pi'
import { runChannel } from '../../../../channels/worker'
import type { MessageHandler } from '../../../../channels/types'
import type { WechatStatus } from '../../shared/status'
import { bindWechat } from './binding'
import { loadWechatAccount, saveWechatAccount } from './credentials'
import { createIlinkClient, type IlinkClient, type WechatAccount } from './ilink'
import { createWechatChannel } from './plugin'

export function createWechatService(
  legacyAccountPath: string,
  handleMessage: MessageHandler,
  client: IlinkClient = createIlinkClient()
) {
  const lifetime = new AbortController()
  const { signal } = lifetime
  let status: WechatStatus = { state: 'unbound' }
  let worker: Promise<void> | undefined
  let binding: Promise<void> | undefined
  let submitPin: ((pin: string) => void) | undefined

  function reportError(error: unknown) {
    if (signal.aborted) return
    status = {
      state: 'error',
      message: error instanceof Error ? error.message : '微信连接失败。'
    }
  }

  function listen(account: WechatAccount) {
    if (signal.aborted) return
    status = { state: 'bound' }
    worker = runChannel(createWechatChannel(account, client), handleMessage, signal).catch(reportError)
  }

  return {
    status: () => status,
    async start() {
      try {
        const account = await loadWechatAccount(legacyAccountPath)
        if (account) listen(account)
      } catch (error) {
        reportError(error)
      }
    },
    bind() {
      if (signal.aborted || binding || status.state === 'bound') return
      status = { state: 'binding', needsPin: false }
      binding = bindWechat(client, {
        showQr(content) {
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
      }, signal).then(async account => {
        await saveWechatAccount(account)
        listen(account)
      }).catch(reportError).finally(() => {
        binding = undefined
      })
    },
    sendPin(pin: string) {
      if (!submitPin) return false
      const submit = submitPin
      submitPin = undefined
      submit(pin)
      return true
    },
    async close() {
      lifetime.abort()
      await Promise.all([binding, worker])
    }
  }
}

export const wechat = createWechatService('data/wechat/account.json', handlePiMessage)
