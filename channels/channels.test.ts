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

test('Turn files can reuse a previous attachment only from a live turn of the same chat', async () => {
  const { openMediaTurn, getTurnFiles } = await import('./attachments')
  const file = { filename: 'image.png', data: Buffer.from('image') }
  const previous = openMediaTurn('chat', [file])
  expect(getTurnFiles(previous.token, previous.mediaId)?.files).toEqual([file])
  previous.close()
  expect(() => getTurnFiles(previous.token)).toThrow()
  const next = openMediaTurn('chat', [])
  const other = openMediaTurn('another-chat', [])
  try {
    expect(getTurnFiles(next.token)?.files).toEqual([])
    expect(getTurnFiles(next.token, previous.mediaId)?.files).toEqual([file])
    expect(() => getTurnFiles(other.token, previous.mediaId)).toThrow()
    expect(() => getTurnFiles(undefined, previous.mediaId)).toThrow()
  } finally {
    next.close()
    other.close()
  }
})

test('Turn replies are scoped to the successful turn and track consumed files', async () => {
  const { openMediaTurn, setTurnReply } = await import('./attachments')
  const saved = openMediaTurn('chat', [])
  const failed = openMediaTurn('chat', [])
  const partial = openMediaTurn('chat', [], true)
  try {
    setTurnReply(saved.token, '已保存。', { consumeFiles: true })
    setTurnReply(partial.token, '已保存，但未能附上原音。')
    expect(saved.replyText).toBe('已保存。')
    expect(saved.filesConsumed).toBe(true)
    expect(failed.replyText).toBeUndefined()
    expect(failed.filesConsumed).toBeUndefined()
    expect(partial.replyText).toContain('未能附上原音')
    expect(partial.filesConsumed).toBeUndefined()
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
  const { openMediaTurn, getTurnFiles, acceptsToolCall } = await import('./attachments')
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
  expect(getTurnFiles(save.token)?.files).toEqual([a, b])
  expect(getTurnFiles(save.token, second.mediaId)?.files).toEqual([a, b])
  save.close()
  const later = openMediaTurn('photos', [])
  expect(getTurnFiles(later.token)?.files).toEqual([])
  expect(getTurnFiles(later.token, second.mediaId)?.files).toEqual([b])
  later.close()
})

test('attachReplyImage handles imageOnly, image-failure text fallback, and image+text modes', async () => {
  const { openMediaTurn, attachReplyImage } = await import('./attachments')
  const { runChannel } = await import('./worker')
  const previous = process.env.DATABASE_URL
  process.env.DATABASE_URL = 'file::memory:'
  resetSqliteClient()

  const controller = new AbortController()
  const m1Done = Promise.withResolvers<void>()
  const m2Done = Promise.withResolvers<void>()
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
            await m1Done.promise
            return {
              cursor: '2',
              messages: [
                { conversationId: 'chat', externalId: 'm2', senderId: 'me', receivedAt: Date.now(), text: '加任务', replyContext: 'c2' }
              ]
            }
          }
          if (cursor === '2') {
            await m2Done.promise
            return {
              cursor: '3',
              messages: [
                { conversationId: 'chat', externalId: 'm3', senderId: 'me', receivedAt: Date.now(), text: '查模板', replyContext: 'c3' }
              ]
            }
          }
          return new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
        },
        async reply(message, text, clientId) {
          events.push(`text:${message.externalId}:${text}:${clientId}`)
          if (message.externalId === 'm2') m2Done.resolve()
        },
        async replyImage(message, image, clientId) {
          if (failImage) throw new Error('upload failed')
          events.push(`image:${message.externalId}:${image.toString()}:${clientId}`)
          if (message.externalId === 'm1') m1Done.resolve()
          if (message.externalId === 'm3') setTimeout(() => controller.abort(), 10)
        }
      },
      async (message, _signal, context) => {
        const turn = openMediaTurn('chat', [])
        try {
          if (message.externalId === 'm1') {
            // 1. imageOnly: true succeeds -> skips text, sends only image
            attachReplyImage(turn.token, async () => Buffer.from('agenda-1'), { imageOnly: true })
            if (context && turn.replyImage) context.replyImage = turn.replyImage
            return '今天有 2 个任务。'
          }
          if (message.externalId === 'm2') {
            // 2. imageOnly: true fails -> falls back to text
            failImage = true
            attachReplyImage(turn.token, async () => Buffer.from('agenda-2'), { imageOnly: true })
            if (context && turn.replyImage) context.replyImage = turn.replyImage
            return '已添加。'
          }
          // 3. imageOnly: false succeeds -> sends both text and image
          failImage = false
          attachReplyImage(turn.token, async () => Buffer.from('agenda-3'), { imageOnly: false })
          if (context && turn.replyImage) context.replyImage = turn.replyImage
          return '已列出本周模板。'
        } finally {
          turn.close()
        }
      },
      AbortSignal.any([controller.signal, AbortSignal.timeout(2000)]),
      { warn: (...args) => warnings.push(args.join(' ')) }
    )

    expect(events).toHaveLength(4)
    expect(events[0]).toMatch(/^image:m1:agenda-1:cindypivot-.*-image$/)
    expect(events[1]).toMatch(/^text:m2:已添加。:cindypivot-/)
    expect(events[2]).toMatch(/^text:m3:已列出本周模板。:cindypivot-/)
    expect(events[3]).toMatch(/^image:m3:agenda-3:cindypivot-.*-image$/)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('已降级发送文字')
  } finally {
    resetSqliteClient()
    if (previous === undefined) delete process.env.DATABASE_URL
    else process.env.DATABASE_URL = previous
  }
})

test('promptWithSession extracts valid assistant text, drains in-flight tools before aborting, and enforces timeout', async () => {
  const { promptWithSession } = await import('./pi')

  // 1. Extracts trimmed text and ignores assistant messages with stopReason === 'error'
  {
    const controller = new AbortController()
    const reply = await promptWithSession(
      {
        subscribe(listener) {
          queueMicrotask(() => {
            listener({ type: 'message_end', message: { role: 'user', content: [], timestamp: 1 } } as never)
            listener({
              type: 'message_end',
              message: {
                role: 'assistant',
                stopReason: 'stop',
                content: [{ type: 'text', text: '  正常回复  ' }]
              }
            } as never)
            listener({
              type: 'message_end',
              message: {
                role: 'assistant',
                stopReason: 'error',
                content: [{ type: 'text', text: '错误输出' }]
              }
            } as never)
            listener({ type: 'agent_settled', aborted: false })
          })
          return () => {}
        },
        async prompt() {},
        async abort() {}
      },
      { message: 'hello', images: [] },
      controller.signal
    )
    expect(reply).toBe('正常回复')
  }

  // 2. Delays abort until both user message persistence and in-flight toolResult complete, then calls abort once
  {
    const signalController = new AbortController()
    const interruptController = new AbortController()
    let listener: ((event: never) => void) | undefined
    let abortCount = 0
    let resolvePrompt: (() => void) | undefined

    const run = promptWithSession(
      {
        subscribe(fn) {
          listener = fn as (event: never) => void
          return () => {
            listener = undefined
          }
        },
        prompt() {
          return new Promise<void>((resolve) => {
            resolvePrompt = resolve
          })
        },
        async abort() {
          abortCount++
          listener?.({ type: 'agent_settled', aborted: true } as never)
          resolvePrompt?.()
        }
      },
      { message: 'work', images: [] },
      signalController.signal,
      interruptController.signal
    )

    // Tool starts before user message_end; interrupt arrives mid-tool -> must not abort yet
    listener?.({ type: 'tool_execution_start', toolCallId: 't1', toolName: 'test', args: {} } as never)
    interruptController.abort()
    expect(abortCount).toBe(0)

    // User message persists while tool t1 is still running -> still must not abort
    listener?.({ type: 'message_end', message: { role: 'user', content: [], timestamp: 1 } } as never)
    expect(abortCount).toBe(0)

    // Tool t1 finishes -> now abort fires once
    listener?.({
      type: 'message_end',
      message: { role: 'toolResult', toolCallId: 't1', toolName: 'test', content: [], isError: false, timestamp: 2 }
    } as never)
    await run
    expect(abortCount).toBe(1)
  }

  // 3. Rejects with Pi timeout and aborts session when timeoutMs expires
  {
    const controller = new AbortController()
    let abortCount = 0
    await expect(
      promptWithSession(
        {
          subscribe() {
            return () => {}
          },
          prompt() {
            return new Promise<void>(() => {})
          },
          async abort() {
            abortCount++
          }
        },
        { message: 'slow', images: [] },
        controller.signal,
        undefined,
        20
      )
    ).rejects.toThrow('Pi timeout')
    expect(abortCount).toBe(1)
  }
})

test('Cuz runs with an empty home, calls MCP and switches models in the same session', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cuz-agent-'))
  const models: string[] = []
  const auth: string[] = []
  const calls: string[] = []
  let hasHistory = false
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(request) {
      if (request.method !== "POST") return new Response(null, {status:405})
      const body = await request.json()
      if (new URL(request.url).pathname === '/mcp') {
        if (!request.headers.get('x-workbench-turn')) return new Response(null, { status: 403 })
        if (body.id == null) return new Response(null, { status: 202 })
        const result = body.method === 'initialize'
          ? { protocolVersion: body.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'test', version: '1' } }
          : body.method === 'tools/list'
            ? { tools: [{ name: 'ping', description: 'ping', inputSchema: { type: 'object', properties: {} } }] }
            : { content: [{ type: 'text', text: 'pong' }] }
        if (body.method === 'tools/call') calls.push(body.params.name)
        return Response.json({ jsonrpc: '2.0', id: body.id, result })
      }
      models.push(body.model)
      auth.push(request.headers.get('authorization') ?? '')
      const tool = body.tools?.find((entry: any) => entry.function.name.endsWith('__ping'))
      const useTool = models.length === 1 && tool
      if (body.model === 'second') hasHistory = JSON.stringify(body.messages).includes('first-turn')
      const delta = useTool
        ? { tool_calls: [{ index: 0, id: 'call_ping', type: 'function', function: { name: tool.function.name, arguments: '{}' } }] }
        : { content: 'ok' }
      const chunk = { id: 'test', object: 'chat.completion.chunk', model: body.model, created: 1,
        choices: [{ index: 0, delta: { role: 'assistant', ...delta }, finish_reason: useTool ? 'tool_calls' : 'stop' }] }
      return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } })
    }
  })
  try {
    const child = Bun.spawn([process.execPath, '-e', `
      import { handlePiMessage } from ${JSON.stringify(join(import.meta.dir, 'pi.ts'))}
      for (const model of ['first', 'second']) {
        process.env.CUZ_AI_MODEL = model
        const reply = await handlePiMessage({
          channelId: 'wechat', accountId: 'bot', conversationId: 'test', text: model + '-turn'
        }, AbortSignal.timeout(5000))
        if (reply !== 'ok') throw new Error(reply)
      }
    `], {
      cwd: dir, env: {
        HOME: dir, PATH: '', CUZ_AI_API_KEY: 'test-key', CUZ_AI_BASE_URL: server.url.href + 'v1',
        WORKBENCH_MCP_URL: server.url.href + 'mcp'
      }, stderr: 'inherit'
    })
    expect(await child.exited).toBe(0)
    expect(calls).toEqual(['ping'])
    expect(models).toEqual(['first', 'first', 'second'])
    expect(auth).toEqual(Array(3).fill('Bearer test-key'))
    expect(hasHistory).toBe(true)
    expect(await Bun.file(join(dir, '.pi/agent/mcp-auth.json')).exists()).toBe(false)
  } finally {
    server.stop(true)
    await rm(dir, { recursive: true, force: true })
  }
}, 15000)
