import { expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resetSqliteClient } from '../../../server/utils/sqlite'
import { ChannelActionError } from '../../types'
import { createTelegramClient } from './api'
import { createTelegramDriver } from './driver'

test('Telegram direct bind validates token, persists across restart, sends text+photo, and disconnects cleanly', async () => {
  const previousDb = process.env.DATABASE_URL
  const directory = await mkdtemp(join(tmpdir(), 'workbench-tg-direct-'))
  process.env.DATABASE_URL = `file:${join(directory, 'app.db')}`
  resetSqliteClient()

  const sentMessages: Array<{ url: string; chatId: string; text?: string; hasPhoto?: boolean }> = []
  let failNextSend = false

  const client = createTelegramClient(async (url, init) => {
    const pathname = url.pathname
    if (pathname.endsWith('/getMe')) {
      if (pathname.includes('bad-token')) {
        return Response.json({ ok: false, error_code: 401, description: 'Unauthorized' }, { status: 401 })
      }
      return Response.json({ ok: true, result: { id: 778899, username: 'cuz_test_bot' } })
    }
    if (pathname.endsWith('/getUpdates')) {
      return new Promise<Response>((_, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
      })
    }
    if (pathname.endsWith('/sendMessage')) {
      if (failNextSend) {
        return Response.json({ ok: false, error_code: 401, description: 'Unauthorized' }, { status: 401 })
      }
      const body = JSON.parse(String(init.body)) as { chat_id: string; text: string }
      sentMessages.push({ url: pathname, chatId: body.chat_id, text: body.text })
      return Response.json({
        ok: true,
        result: { message_id: 100 + sentMessages.length, chat: { id: Number(body.chat_id), type: 'private' } }
      })
    }
    if (pathname.endsWith('/sendPhoto')) {
      const form = init.body as FormData
      const photo = form.get('photo') as File | null
      expect(photo).not.toBeNull()
      expect(Buffer.from(await photo!.arrayBuffer()).toString()).toBe('png-bytes')
      sentMessages.push({ url: pathname, chatId: String(form.get('chat_id')), hasPhoto: true })
      return Response.json({
        ok: true,
        result: { message_id: 200 + sentMessages.length, chat: { id: 999001, type: 'private' } }
      })
    }
    return Response.json({ ok: true, result: true })
  })

  const driver = createTelegramDriver(() => 'ok', client)

  try {
    await driver.start()
    expect(driver.status()).toEqual({ state: 'unbound' })

    // Invalid token immediately throws ChannelActionError(400)
    await expect(
      driver.handleAction!({ action: 'bind', token: 'bad-token', chatId: '999001' })
    ).rejects.toMatchObject({ statusCode: 400 } satisfies Partial<ChannelActionError>)
    expect(driver.status()).toEqual({ state: 'unbound' })

    // Valid token + chatId connects immediately and persists
    const bound = await driver.handleAction!({ action: 'bind', token: '123456:valid-token', chatId: '999001' })
    expect(bound).toEqual({ state: 'connected', accountLabel: '@cuz_test_bot (999001)' })

    await driver.close()

    // Reload on a fresh driver instance
    const reloaded = createTelegramDriver(() => 'ok', client)
    try {
      await reloaded.start()
      expect(reloaded.status()).toEqual({ state: 'connected', accountLabel: '@cuz_test_bot (999001)' })

      const delivery = await reloaded.send!(
        { text: '提醒：今天 22:00 喷药', image: async () => Buffer.from('png-bytes') },
        AbortSignal.timeout(5_000)
      )
      expect(delivery.imageError).toBeUndefined()
      expect(sentMessages).toEqual([
        { url: '/bot123456:valid-token/sendMessage', chatId: '999001', text: '提醒：今天 22:00 喷药' },
        { url: '/bot123456:valid-token/sendPhoto', chatId: '999001', hasPhoto: true }
      ])

      // 401 during send transitions driver to error state
      failNextSend = true
      await expect(
        reloaded.send!({ text: '再试一次' }, AbortSignal.timeout(5_000))
      ).rejects.toThrow('失效')
      expect(reloaded.status().state).toBe('error')

      // Disconnect clears DB and restores unbound
      const disconnected = await reloaded.handleAction!({ action: 'disconnect' })
      expect(disconnected).toEqual({ state: 'unbound' })
    } finally {
      await reloaded.close()
    }
  } finally {
    await driver.close()
    resetSqliteClient()
    if (previousDb === undefined) delete process.env.DATABASE_URL
    else process.env.DATABASE_URL = previousDb
    await rm(directory, { recursive: true, force: true })
  }
})

test('Telegram auto-pairing pairs on 6-digit private code, downloads inbound photos, and delivers replies', async () => {
  const previousDb = process.env.DATABASE_URL
  const directory = await mkdtemp(join(tmpdir(), 'workbench-tg-pair-'))
  process.env.DATABASE_URL = `file:${join(directory, 'app.db')}`
  resetSqliteClient()

  let capturedCode = ''
  let updateStep = 0
  const offsetsSeen: Array<number | undefined> = []
  const handledMessages: Array<{ text: string; imageText: string }> = []
  const replies: string[] = []
  const pairedDone = Promise.withResolvers<void>()
  const inboundReplied = Promise.withResolvers<void>()

  const client = createTelegramClient(async (url, init) => {
    const pathname = url.pathname
    if (pathname.endsWith('/getMe')) {
      return Response.json({ ok: true, result: { id: 5566, username: 'pair_bot' } })
    }
    if (pathname.endsWith('/getUpdates')) {
      const body = JSON.parse(String(init.body)) as { offset?: number }
      offsetsSeen.push(body.offset)
      updateStep += 1
      if (updateStep === 1) {
        // Initial drain returns an old update 10
        return Response.json({ ok: true, result: [{ update_id: 10 }] })
      }
      if (updateStep === 2) {
        // Returns group wrong message + private wrong code + matching private code
        return Response.json({
          ok: true,
          result: [
            {
              update_id: 11,
              message: { message_id: 1, date: 1700000001, chat: { id: -500, type: 'group' }, text: capturedCode }
            },
            {
              update_id: 12,
              message: { message_id: 2, date: 1700000002, chat: { id: 888002, type: 'private' }, text: '000000' }
            },
            {
              update_id: 13,
              message: { message_id: 3, date: 1700000003, chat: { id: 888002, type: 'private' }, from: { id: 888002 }, text: ` ${capturedCode} ` }
            }
          ]
        })
      }
      if (updateStep === 3) {
        // Inbound photo + caption after pairing completed (runChannel starts at offset 14)
        return Response.json({
          ok: true,
          result: [
            {
              update_id: 14,
              message: {
                message_id: 4,
                date: 1700000010,
                chat: { id: 888002, type: 'private' },
                from: { id: 888002 },
                caption: 'task 修一下这张报错图',
                photo: [
                  { file_id: 'small-photo', width: 90, height: 90 },
                  { file_id: 'large-photo', width: 800, height: 600 }
                ]
              }
            }
          ]
        })
      }
      return new Promise<Response>((_, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
      })
    }
    if (pathname.endsWith('/getFile')) {
      const body = JSON.parse(String(init.body)) as { file_id: string }
      expect(body.file_id).toBe('large-photo')
      return Response.json({ ok: true, result: { file_id: 'large-photo', file_size: 11, file_path: 'photos/err.png' } })
    }
    if (pathname.endsWith('/file/bot123:pair/photos/err.png')) {
      return new Response(Buffer.from('photo-hello'), { status: 200 })
    }
    if (pathname.endsWith('/sendChatAction')) {
      return Response.json({ ok: true, result: true })
    }
    if (pathname.endsWith('/sendMessage')) {
      const body = JSON.parse(String(init.body)) as { chat_id: string; text: string }
      replies.push(`${body.chat_id}:${body.text}`)
      if (body.text.startsWith('绑定成功')) pairedDone.resolve()
      if (body.text === '已加入看板') inboundReplied.resolve()
      return Response.json({
        ok: true,
        result: { message_id: 50 + replies.length, chat: { id: Number(body.chat_id), type: 'private' } }
      })
    }
    return Response.json({ ok: true, result: true })
  })

  const driver = createTelegramDriver((msg) => {
    handledMessages.push({
      text: msg.text,
      imageText: msg.images?.[0]?.toString() ?? ''
    })
    return '已加入看板'
  }, client)

  try {
    const bindingStatus = await driver.handleAction!({ action: 'bind', token: '123:pair' })
    expect(bindingStatus.state).toBe('binding')
    const detail = bindingStatus.state === 'binding' ? bindingStatus.detail ?? '' : ''
    const codeMatch = /\b(\d{6})\b/.exec(detail)
    expect(codeMatch).not.toBeNull()
    capturedCode = codeMatch![1]!

    await Promise.race([
      pairedDone.promise,
      new Promise((_, reject) => setTimeout(() => reject(new Error('Pairing timed out')), 4000))
    ])
    await Promise.race([
      inboundReplied.promise,
      new Promise((_, reject) => setTimeout(() => reject(new Error('Inbound reply timed out')), 4000))
    ])

    expect(driver.status()).toEqual({ state: 'connected', accountLabel: '@pair_bot (888002)' })
    // Drain (undefined) -> pairing (11) -> runChannel worker starts strictly at 14 (skips pairing message 13!)
    expect(offsetsSeen.slice(0, 3)).toEqual([undefined, 11, 14])
    expect(handledMessages).toEqual([{ text: 'task 修一下这张报错图', imageText: 'photo-hello' }])
    expect(replies).toContain('888002:已加入看板')
  } finally {
    await driver.close()
    resetSqliteClient()
    if (previousDb === undefined) delete process.env.DATABASE_URL
    else process.env.DATABASE_URL = previousDb
    await rm(directory, { recursive: true, force: true })
  }
})
