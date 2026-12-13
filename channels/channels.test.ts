import { expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ChannelStatus } from '../shared/channels'
import { resetSqliteClient } from '../server/utils/sqlite'
import { createChannelManager } from './manager'
import { ChannelActionError, type ChannelDriver } from './types'

function createMockDriver(options: {
  id: string
  name?: string
  outbound?: boolean
  initialStatus?: ChannelStatus
  onSend?: (text: string) => Promise<string> | string
}): ChannelDriver & { setStatus(next: ChannelStatus): void; sent: string[] } {
  let status: ChannelStatus = options.initialStatus ?? { state: 'connected' }
  const sent: string[] = []
  const outbound = options.outbound ?? true

  return {
    meta: {
      id: options.id,
      name: options.name ?? options.id,
      description: `${options.id} mock driver`,
      authMode: 'credentials',
      capabilities: { inbound: true, outbound }
    },
    sent,
    setStatus(next: ChannelStatus) {
      status = next
    },
    status() {
      return status
    },
    async start() {},
    async close() {},
    ...(outbound
      ? {
          async send(message: { text: string }) {
            sent.push(message.text)
            const clientId = options.onSend ? await options.onSend(message.text) : `${options.id}-msg-${sent.length}`
            return { clientId }
          }
        }
      : {})
  }
}

test('ChannelManager routes default, explicit, and broadcast outbound messages and persists default preference', async () => {
  const previousDb = process.env.DATABASE_URL
  const directory = await mkdtemp(join(tmpdir(), 'workbench-channels-'))
  process.env.DATABASE_URL = `file:${join(directory, 'app.db')}`
  resetSqliteClient()

  try {
    const wechat = createMockDriver({ id: 'wechat', name: '微信' })
    const telegram = createMockDriver({ id: 'telegram', name: 'Telegram' })
    const inboundOnly = createMockDriver({ id: 'inbound-only', outbound: false })
    const failing = createMockDriver({
      id: 'feishu',
      name: '飞书',
      onSend() {
        throw new Error('飞书 webhook 超时')
      }
    })

    const manager = createChannelManager([wechat, telegram, inboundOnly, failing])
    await manager.start()

    // 1. No default set -> auto-picks first connected outbound channel (wechat)
    const initialOverview = await manager.overview()
    expect(initialOverview.defaultChannelId).toBeNull()
    expect(initialOverview.effectiveDefaultChannelId).toBe('wechat')

    const autoSend = await manager.send({ text: '自动路由消息' })
    expect(autoSend).toEqual({
      ok: true,
      allSucceeded: true,
      results: [{ channelId: 'wechat', ok: true, clientId: 'wechat-msg-1' }]
    })

    // 2. Persist default channel preference and verify across new manager instance
    await expect(manager.setDefaultChannel('unknown')).rejects.toMatchObject({ statusCode: 404 } satisfies Partial<ChannelActionError>)
    await expect(manager.setDefaultChannel('inbound-only')).rejects.toMatchObject({ statusCode: 400 } satisfies Partial<ChannelActionError>)

    const updatedOverview = await manager.setDefaultChannel('telegram')
    expect(updatedOverview.defaultChannelId).toBe('telegram')
    expect(updatedOverview.effectiveDefaultChannelId).toBe('telegram')

    const managerReloaded = createChannelManager([wechat, telegram, inboundOnly, failing])
    const reloadedOverview = await managerReloaded.overview()
    expect(reloadedOverview.defaultChannelId).toBe('telegram')
    expect(reloadedOverview.effectiveDefaultChannelId).toBe('telegram')

    const defaultSend = await managerReloaded.send({ text: '发给默认渠道' })
    expect(defaultSend.results).toEqual([{ channelId: 'telegram', ok: true, clientId: 'telegram-msg-1' }])

    // 3. Configured default offline -> falls back to first connected outbound channel for 'default'
    telegram.setStatus({ state: 'unbound' })
    const fallbackOverview = await managerReloaded.overview()
    expect(fallbackOverview.defaultChannelId).toBe('telegram')
    expect(fallbackOverview.effectiveDefaultChannelId).toBe('wechat')

    const fallbackSend = await managerReloaded.send({ text: '回退消息' })
    expect(fallbackSend.results).toEqual([{ channelId: 'wechat', ok: true, clientId: 'wechat-msg-2' }])

    // 4. Explicit target does NOT fall back when offline
    const explicitOffline = await managerReloaded.send({ target: 'telegram', text: '定向给离线渠道' })
    expect(explicitOffline).toEqual({
      ok: false,
      allSucceeded: false,
      results: [{ channelId: 'telegram', ok: false, error: '该渠道当前未连接。' }]
    })

    // 5. Explicit multi-target isolates per-channel failure
    const multiSend = await managerReloaded.send({ target: ['wechat', 'feishu'], text: '多渠道测试' })
    expect(multiSend.ok).toBe(true)
    expect(multiSend.allSucceeded).toBe(false)
    expect(multiSend.results).toEqual([
      { channelId: 'wechat', ok: true, clientId: 'wechat-msg-3' },
      { channelId: 'feishu', ok: false, error: '飞书 webhook 超时' }
    ])

    // 6. Broadcast sends to all connected outbound channels and skips disconnected/inbound-only
    telegram.setStatus({ state: 'connected' })
    const broadcast = await managerReloaded.send({ target: 'all', text: '广播消息' })
    expect(broadcast.ok).toBe(true)
    expect(broadcast.allSucceeded).toBe(false)
    expect(broadcast.results.map(r => r.channelId)).toEqual(['wechat', 'telegram', 'feishu'])
    expect(inboundOnly.sent).toEqual([])

    // 7. No connected outbound channels at all
    wechat.setStatus({ state: 'unbound' })
    telegram.setStatus({ state: 'unbound' })
    failing.setStatus({ state: 'error', message: 'disconnected' })
    const noneConnected = await managerReloaded.send({ text: '无渠道在线' })
    expect(noneConnected.ok).toBe(false)
    expect(noneConnected.results[0]?.ok).toBe(false)

    await managerReloaded.close()
    await manager.close()
  } finally {
    resetSqliteClient()
    if (previousDb === undefined) delete process.env.DATABASE_URL
    else process.env.DATABASE_URL = previousDb
    await rm(directory, { recursive: true, force: true })
  }
})

test('Timeline can reuse a previous attachment only from a live turn of the same chat', async () => {
  const { openMediaTurn, timelineFiles } = await import('./attachments')
  const file = { filename: 'image.png', data: Buffer.from('image') }
  const previous = openMediaTurn('chat', [file])
  expect(timelineFiles(previous.token, previous.mediaId)?.files).toEqual([file])
  previous.close()
  expect(() => timelineFiles(previous.token)).toThrow()
  const next = openMediaTurn('chat', [])
  const other = openMediaTurn('another-chat', [])
  try {
    expect(timelineFiles(next.token)?.files).toEqual([])
    expect(timelineFiles(next.token, previous.mediaId)?.files).toEqual([file])
    expect(() => timelineFiles(other.token, previous.mediaId)).toThrow()
    expect(() => timelineFiles(undefined, previous.mediaId)).toThrow()
  } finally {
    next.close()
    other.close()
  }
})

test('Timeline confirmations are scoped to the successful turn and flag missing audio', async () => {
  const { openMediaTurn, confirmTimelineSave } = await import('./attachments')
  const saved = openMediaTurn('chat', [])
  const failed = openMediaTurn('chat', [])
  const partial = openMediaTurn('chat', [], true)
  try {
    confirmTimelineSave(saved.token, false)
    confirmTimelineSave(partial.token, true)
    expect(saved.timelineReply).toBe('已保存到 Timeline。')
    expect(failed.timelineReply).toBeUndefined()
    expect(partial.timelineReply).toContain('未能附上原音')
  } finally {
    saved.close()
    failed.close()
    partial.close()
  }
})

test('a new message interrupts only its own chat, ignoring replays and stale replies', async () => {
  const { runChannel } = await import('./worker')
  const previous = process.env.DATABASE_URL
  process.env.DATABASE_URL = 'file::memory:'
  resetSqliteClient()
  const controller = new AbortController()
  const started = Promise.withResolvers<void>()
  const otherReplied = Promise.withResolvers<void>()
  const replies: string[] = []
  const handled: string[] = []
  const row = (conversationId: string, text: string) => ({
    conversationId, externalId: text, senderId: 'me', receivedAt: Date.now(), text, replyContext: text
  })
  try {
    await runChannel({
      id: 'test', accountId: 'test',
      async receive(cursor, signal) {
        if (!cursor) return { cursor: '1', messages: [row('a', 'first')] }
        if (cursor === '1') {
          await started.promise
          return { cursor: '2', messages: [row('a', 'first'), row('b', 'other')] }
        }
        if (cursor === '2') {
          await otherReplied.promise
          return { cursor: '3', messages: [row('a', 'last')] }
        }
        return new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
      },
      async reply(message, text) {
        replies.push(text)
        if (message.conversationId === 'b') otherReplied.resolve()
        if (text === 'last') setTimeout(() => controller.abort(), 10)
      }
    }, async (message, signal, context) => {
      handled.push(message.text)
      if (message.text === 'first') {
        started.resolve()
        await new Promise<void>(resolve => AbortSignal.any([signal, context!.interrupt]).addEventListener('abort', () => resolve()))
        handled.push('interrupted')
      }
      return message.text
    }, AbortSignal.any([controller.signal, AbortSignal.timeout(2000)]))
    expect(handled).toEqual(['first', 'other', 'interrupted', 'last'])
    expect(replies).toEqual(['other', 'last'])
  } finally {
    resetSqliteClient()
    if (previous === undefined) delete process.env.DATABASE_URL
    else process.env.DATABASE_URL = previous
  }
})

test('interrupted turns share originals but historical media IDs stay scoped to one message', async () => {
  const { openMediaTurn, timelineFiles, acceptsToolCall } = await import('./attachments')
  const controller = new AbortController()
  const pending = { files: [], missingVoice: false, interrupt: controller.signal }
  const [a, b] = ['1.png', '2.png'].map(filename => ({ filename, data: Buffer.from(filename) }))
  const first = openMediaTurn('photos', [a!], false, pending)
  expect(acceptsToolCall(first.token)).toBe(true)
  controller.abort()
  expect(acceptsToolCall(first.token)).toBe(false)
  first.close()
  pending.interrupt = new AbortController().signal
  const second = openMediaTurn('photos', [b!], false, pending)
  second.close()
  const save = openMediaTurn('photos', [], false, pending)
  expect(timelineFiles(save.token)?.files).toEqual([a, b])
  expect(timelineFiles(save.token, second.mediaId)?.files).toEqual([a, b])
  save.close()
  const later = openMediaTurn('photos', [])
  expect(timelineFiles(later.token)?.files).toEqual([])
  expect(timelineFiles(later.token, second.mediaId)?.files).toEqual([b])
  later.close()
})

test('attachReplyImage sends replyImage after reply text and tolerates non-auth image errors', async () => {
  const { openMediaTurn, attachReplyImage } = await import('./attachments')
  const { runChannel } = await import('./worker')
  const previous = process.env.DATABASE_URL
  process.env.DATABASE_URL = 'file::memory:'
  resetSqliteClient()

  const controller = new AbortController()
  const firstDone = Promise.withResolvers<void>()
  const events: string[] = []
  const warnings: string[] = []
  let failImage = false

  try {
    await runChannel(
      {
        id: 'test',
        accountId: 'test',
        async receive(cursor, signal) {
          if (!cursor) {
            return {
              cursor: '1',
              messages: [
                { conversationId: 'chat', externalId: 'm1', senderId: 'me', receivedAt: Date.now(), text: '查任务', replyContext: 'c1' }
              ]
            }
          }
          if (cursor === '1') {
            await firstDone.promise
            return {
              cursor: '2',
              messages: [
                { conversationId: 'chat', externalId: 'm2', senderId: 'me', receivedAt: Date.now(), text: '加任务', replyContext: 'c2' }
              ]
            }
          }
          return new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
        },
        async reply(message, text, clientId) {
          events.push(`text:${message.externalId}:${text}:${clientId}`)
        },
        async replyImage(message, image, clientId) {
          if (failImage) throw new Error('upload failed')
          events.push(`image:${message.externalId}:${image.toString()}:${clientId}`)
          firstDone.resolve()
        }
      },
      async (message, _signal, context) => {
        const turn = openMediaTurn('chat', [])
        try {
          if (message.externalId === 'm1') {
            attachReplyImage(turn.token, async () => Buffer.from('agenda-1'))
            if (context && turn.replyImage) context.replyImage = turn.replyImage
            return '今天有 2 个任务。'
          }
          failImage = true
          attachReplyImage(turn.token, async () => Buffer.from('agenda-2'))
          if (context && turn.replyImage) context.replyImage = turn.replyImage
          return '已添加。'
        } finally {
          turn.close()
        }
      },
      AbortSignal.any([controller.signal, AbortSignal.timeout(2000)]),
      {
        warn: (...args) => {
          warnings.push(args.join(' '))
          setTimeout(() => controller.abort(), 10)
        }
      }
    )

    expect(events).toHaveLength(3)
    expect(events[0]).toMatch(/^text:m1:今天有 2 个任务。:cindypivot-/)
    expect(events[1]).toMatch(/^image:m1:agenda-1:cindypivot-.*-image$/)
    expect(events[2]).toMatch(/^text:m2:已添加。:cindypivot-/)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('回复图片发送失败')
  } finally {
    resetSqliteClient()
    if (previous === undefined) delete process.env.DATABASE_URL
    else process.env.DATABASE_URL = previous
  }
})
