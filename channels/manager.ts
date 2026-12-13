import type {
  ChannelDeliveryResult,
  ChannelStatus,
  ChannelsOverview,
  SendChannelMessageResult
} from '../shared/channels'
import { openChannelSettingsStore } from './store'
import { ChannelActionError, type ChannelDriver, type SendChannelMessageInput } from './types'

const DEFAULT_SEND_TIMEOUT_MS = 15_000

export function createChannelManager(drivers: ChannelDriver[]) {
  const driverMap = new Map<string, ChannelDriver>()
  for (const driver of drivers) {
    if (driverMap.has(driver.meta.id)) {
      throw new Error(`重复注册消息渠道驱动：${driver.meta.id}`)
    }
    driverMap.set(driver.meta.id, driver)
  }

  function isOutboundReady(driver: ChannelDriver): boolean {
    return driver.meta.capabilities.outbound
      && typeof driver.send === 'function'
      && driver.status().state === 'connected'
  }

  function resolveEffectiveDefault(configuredId: string | null): string | null {
    if (configuredId) {
      const configured = driverMap.get(configuredId)
      if (configured && isOutboundReady(configured)) return configuredId
    }
    for (const driver of driverMap.values()) {
      if (isOutboundReady(driver)) return driver.meta.id
    }
    return null
  }

  async function overview(): Promise<ChannelsOverview> {
    const settingsStore = await openChannelSettingsStore()
    const defaultChannelId = await settingsStore.getDefaultOutboundChannel()
    const channels = Array.from(driverMap.values()).map(driver => ({
      meta: driver.meta,
      status: driver.status()
    }))

    return {
      defaultChannelId,
      effectiveDefaultChannelId: resolveEffectiveDefault(defaultChannelId),
      channels
    }
  }

  return {
    listDrivers(): ChannelDriver[] {
      return Array.from(driverMap.values())
    },

    getDriver(id: string): ChannelDriver | undefined {
      return driverMap.get(id)
    },

    async start(): Promise<void> {
      await Promise.all(Array.from(driverMap.values(), driver => driver.start()))
    },

    async close(): Promise<void> {
      await Promise.allSettled(Array.from(driverMap.values(), driver => driver.close()))
    },

    overview,

    async setDefaultChannel(channelId: string | null): Promise<ChannelsOverview> {
      if (channelId !== null) {
        const driver = driverMap.get(channelId)
        if (!driver) {
          throw new ChannelActionError(404, '未找到该消息渠道。')
        }
        if (!driver.meta.capabilities.outbound) {
          throw new ChannelActionError(400, '该渠道不支持主动推送消息。')
        }
      }

      const settingsStore = await openChannelSettingsStore()
      await settingsStore.setDefaultOutboundChannel(channelId)
      return overview()
    },

    async dispatchAction(channelId: string, payload: unknown): Promise<ChannelStatus> {
      const driver = driverMap.get(channelId)
      if (!driver) {
        throw new ChannelActionError(404, '未找到该消息渠道。')
      }
      if (!driver.handleAction) {
        throw new ChannelActionError(400, '该渠道不支持此操作。')
      }
      return await driver.handleAction(payload)
    },

    async send(input: SendChannelMessageInput): Promise<SendChannelMessageResult> {
      if (!input.text || !input.text.trim()) {
        throw new Error('消息正文不能为空。')
      }

      const timeoutSignal = AbortSignal.timeout(input.timeoutMs ?? (input.image ? 60_000 : DEFAULT_SEND_TIMEOUT_MS))
      const signal = input.signal
        ? AbortSignal.any([input.signal, timeoutSignal])
        : timeoutSignal

      let targetIds: string[]
      if (input.target === undefined || input.target === 'default') {
        const settingsStore = await openChannelSettingsStore()
        const configuredDefault = await settingsStore.getDefaultOutboundChannel()
        const resolved = resolveEffectiveDefault(configuredDefault)
        if (!resolved) {
          return {
            ok: false,
            allSucceeded: false,
            results: [{
              channelId: configuredDefault ?? 'default',
              ok: false,
              error: '当前没有已连接且支持主动推送的消息渠道。'
            }]
          }
        }
        targetIds = [resolved]
      } else if (input.target === 'all') {
        targetIds = Array.from(driverMap.values())
          .filter(isOutboundReady)
          .map(driver => driver.meta.id)
        if (targetIds.length === 0) {
          return { ok: false, allSucceeded: false, results: [] }
        }
      } else {
        const rawIds = Array.isArray(input.target) ? input.target : [input.target]
        targetIds = Array.from(new Set(rawIds.filter(Boolean)))
        if (targetIds.length === 0) {
          return { ok: false, allSucceeded: false, results: [] }
        }
      }

      const outbound = {
        text: input.text,
        image: input.image,
        source: input.source,
        dedupeKey: input.dedupeKey,
        recipient: input.recipient
      }

      const results: ChannelDeliveryResult[] = await Promise.all(targetIds.map(async (channelId) => {
        const driver = driverMap.get(channelId)
        if (!driver) {
          return { channelId, ok: false, error: '未找到该消息渠道。' }
        }
        if (!driver.meta.capabilities.outbound || !driver.send) {
          return { channelId, ok: false, error: '该渠道不支持主动推送消息。' }
        }
        if (driver.status().state !== 'connected') {
          return { channelId, ok: false, error: '该渠道当前未连接。' }
        }

        try {
          const delivery = await driver.send(outbound, signal)
          return { channelId, ok: true, ...delivery }
        } catch (error) {
          return {
            channelId,
            ok: false,
            error: error instanceof Error ? error.message : '发送失败。'
          }
        }
      }))

      return {
        ok: results.some(result => result.ok),
        allSucceeded: results.length > 0 && results.every(result => result.ok && !result.imageError),
        results
      }
    }
  }
}

export type ChannelManager = ReturnType<typeof createChannelManager>
