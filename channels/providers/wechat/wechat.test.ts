import { createCipheriv, createDecipheriv } from 'node:crypto'
import { expect, test } from 'bun:test'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getSqliteClient, resetSqliteClient } from '../../../server/utils/sqlite'
import { openChannelAccountStore } from '../../store'
import { ChannelActionError } from '../../types'
import { runChannel } from '../../worker'
import { bindWechat } from './binding'
import { createWechatChannel, createWechatDriver } from './driver'
import { createIlinkClient } from './ilink'

test('binding follows the redirect and submits the PIN before accepting credentials', async () => {
  const requests: URL[] = []
  const client = createIlinkClient(async (url, init) => {
    requests.push(url)
    switch (requests.length) {
      case 1:
        expect(init.method).toBe('POST')
        return Response.json({ qrcode: 'qr-key', qrcode_img_content: 'qr-content' })
      case 2:
        return Response.json({ status: 'scaned_but_redirect', redirect_host: 'example.weixin.qq.com' })
      case 3:
        return Response.json({ status: 'need_verifycode' })
      default:
        return Response.json({
          status: 'confirmed',
          ilink_bot_id: 'bot',
          ilink_user_id: 'owner',
          bot_token: 'token',
          baseurl: 'https://example.weixin.qq.com'
        })
    }
  })
  const account = await bindWechat(client, {
    showQr: content => expect(content).toBe('qr-content'),
    readPin: async () => '1234'
  }, AbortSignal.timeout(5_000))
  expect(requests[2]?.host).toBe('example.weixin.qq.com')
  expect(requests[3]?.searchParams.get('verify_code')).toBe('1234')
  expect(account.ownerId).toBe('owner')
})

test('stores cursor and large message IDs, resumes an unsent reply, ignores replays, and supports outbound send + disconnect', async () => {
  const previousDb = process.env.DATABASE_URL
  const directory = await mkdtemp(join(tmpdir(), 'workbench-wechat-'))
  const dbPath = join(directory, 'app.db')
  process.env.DATABASE_URL = `file:${dbPath}`
  resetSqliteClient()

  const account = {
    accountId: 'bot',
    ownerId: 'owner',
    token: 'token',
    origin: 'https://ilinkai.weixin.qq.com'
  }
  const message = `{
    "message_id": 18446744073709551614,
    "message_type": 1,
    "from_user_id": "owner",
    "context_token": "reply-context",
    "item_list": [{ "type": 1, "text_item": { "text": "你好" } }]
  }`
  const replay = new Response(`{"get_updates_buf":"next","msgs":[${message},${message}]}`)
  const firstRun = new AbortController()
  const secondRun = new AbortController()
  let handled = 0
  let sentId: string | undefined
  let cursor: string | undefined
  let polls = 0
  let secondRunSends = 0

  const firstClient = createIlinkClient(async (url, init) => {
    if (url.pathname.endsWith('/getupdates')) return replay.clone()
    if (url.pathname.endsWith('/getconfig')) return new Response(null, { status: 503 })
    sentId = JSON.parse(String(init.body)).msg.client_id
    firstRun.abort()
    throw new Error('Simulated interruption before successful send')
  })
  const secondClient = createIlinkClient(async (url, init) => {
    const body = JSON.parse(String(init.body))
    if (url.pathname.endsWith('/sendmessage')) {
      secondRunSends++
      expect(body.msg.client_id).toBe(sentId)
      expect(body.msg.context_token).toBe('reply-context')
      expect(body.msg.item_list[0].text_item.text).toBe('已收到')
      return Response.json({ ret: 0 })
    }
    cursor = body.get_updates_buf
    if (polls++ === 0) return replay.clone()
    secondRun.abort()
    return Response.json({ ret: 0 })
  })
  const handle = () => {
    handled++
    return '已收到'
  }

  try {
    await runChannel(createWechatChannel(account, firstClient), handle, firstRun.signal)
    await runChannel(createWechatChannel(account, secondClient), handle, secondRun.signal)
    expect(cursor).toBe('next')
    expect(handled).toBe(1)
    expect(secondRunSends).toBe(1)

    const rows = await getSqliteClient().execute('SELECT external_id, processed_at FROM channel_messages')
    expect(rows.rows).toHaveLength(1)
    expect(rows.rows[0]?.external_id).toBe('18446744073709551614')
    expect(rows.rows[0]?.processed_at).toBeGreaterThan(0)

    const accountStore = await openChannelAccountStore()
    await accountStore.save({
      channelId: 'wechat',
      accountId: account.accountId,
      ownerId: account.ownerId,
      configJson: JSON.stringify({ token: account.token, origin: account.origin })
    })

    const { promise: polled, resolve: onPoll } = Promise.withResolvers<string>()
    let stopped = false
    let sessionExpired = false
    const outboundBodies: Array<Record<string, unknown>> = []

    let uploadKey = ''
    let uploaded = Buffer.alloc(0)
    let uploadFailed = false
    const appClient = createIlinkClient((url, init) => {
      if (url.pathname.endsWith('/getuploadurl')) {
        const ticket = JSON.parse(String(init.body))
        uploadKey = ticket.aeskey
        expect(ticket.to_user_id).toBe('owner')
        expect(ticket.media_type).toBe(1)
        return Promise.resolve(Response.json({ upload_param: 'key+1' }))
      }
      if (url.pathname === '/c2c/upload') {
        expect(url.searchParams.get('encrypted_query_param')).toBe('key+1')
        const decipher = createDecipheriv('aes-128-ecb', Buffer.from(uploadKey, 'hex'), null)
        uploaded = Buffer.concat([decipher.update(init.body as Buffer), decipher.final()])
        return Promise.resolve(uploadFailed ? new Response(null, { status: 500 })
          : new Response(null, { headers: { 'x-encrypted-param': 'download' } }))
      }
      if (url.pathname.endsWith('/sendmessage')) {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>
        outboundBodies.push(body)
        if (sessionExpired) {
          return Promise.resolve(Response.json({ errcode: -14 }))
        }
        return Promise.resolve(Response.json({ ret: 0 }))
      }
      return new Promise((_resolve, reject) => {
        onPoll(JSON.parse(String(init.body)).get_updates_buf)
        init.signal?.addEventListener('abort', () => {
          stopped = true
          reject(init.signal?.reason)
        }, { once: true })
      })
    })

    const driver = createWechatDriver(handle, appClient)
    try {
      await driver.start()
      expect(driver.status()).toEqual({ state: 'connected', accountLabel: 'owner' })
      expect(await polled).toBe('next')
      expect((await stat(dbPath)).mode & 0o777).toBe(0o600)

      // Outbound send reuses latest reply_context and builds deterministic clientId from dedupeKey
      const firstSend = await driver.send!({ text: '定时提醒：喝水', dedupeKey: 'task-1' }, AbortSignal.timeout(2_000))
      const secondSend = await driver.send!({ text: '定时提醒：喝水', dedupeKey: 'task-1' }, AbortSignal.timeout(2_000))
      expect(firstSend.clientId).toBe(secondSend.clientId)
      expect((outboundBodies[0] as { msg: { context_token: string; to_user_id: string } }).msg.context_token).toBe('reply-context')
      expect((outboundBodies[0] as { msg: { to_user_id: string } }).msg.to_user_id).toBe('owner')

      const reminder = {
        text: '任务提醒',
        dedupeKey: 'task-2',
        image: async () => Buffer.from('agenda')
      }
      const delivery = await driver.send!(reminder, AbortSignal.timeout(2_000))
      expect(uploaded.toString()).toBe('agenda')
      expect(outboundBodies[2]).toMatchObject({ msg: { client_id: delivery.clientId, item_list: [{ type: 1 }] } })
      expect(outboundBodies[3]).toMatchObject({
        msg: {
          client_id: delivery.clientId + '-image',
          context_token: 'reply-context',
          to_user_id: 'owner',
          item_list: [{
            type: 2,
            image_item: {
              mid_size: 16,
              media: { encrypt_query_param: 'download', aes_key: Buffer.from(uploadKey).toString('base64') }
            }
          }]
        }
      })
      uploadFailed = true
      const partial = await driver.send!({ ...reminder, dedupeKey: 'task-3' }, AbortSignal.timeout(2_000))
      expect(partial.imageError).toBe('微信图片上传失败。')
      expect(outboundBodies).toHaveLength(5)

      // Submitting PIN when not waiting throws 409 ChannelActionError
      await expect(driver.handleAction!({ action: 'pin', pin: '1234' })).rejects.toMatchObject({
        statusCode: 409
      } satisfies Partial<ChannelActionError>)

      // Session expiry (-14) during outbound send marks driver as error
      sessionExpired = true
      await expect(driver.send!({ text: '失效测试' }, AbortSignal.timeout(2_000))).rejects.toThrow('微信会话已失效')
      expect(driver.status().state).toBe('error')

      // Sending while not connected fails cleanly
      await expect(driver.send!({ text: '未连接测试' }, AbortSignal.timeout(2_000))).rejects.toThrow('微信尚未绑定')

      // Disconnect clears account record and sets unbound
      expect(await driver.handleAction!({ action: 'disconnect' })).toEqual({ state: 'unbound' })
      expect(await accountStore.get('wechat')).toBeUndefined()
    } finally {
      await driver.close()
    }
    expect(stopped).toBe(true)

    const interrupted = new AbortController()
    const resumed = new AbortController()
    const interruptedClient = createIlinkClient(async () => new Response(
      `{"get_updates_buf":"after-interruption","msgs":[${message.replace('18446744073709551614', '18446744073709551615')}]}`
    ))
    await runChannel(createWechatChannel(account, interruptedClient), () => {
      interrupted.abort()
      throw new Error('Interrupted after a possible MCP write')
    }, interrupted.signal)

    const resumedClient = createIlinkClient(async (url, init) => {
      if (url.pathname.endsWith('/sendmessage')) {
        expect(JSON.parse(String(init.body)).msg.item_list[0].text_item.text).toContain('处理在回复前中断')
      } else {
        resumed.abort()
      }
      return Response.json({ ret: 0 })
    })
    await runChannel(createWechatChannel(account, resumedClient), handle, resumed.signal)
    expect(handled).toBe(1)
  } finally {
    resetSqliteClient()
    if (previousDb === undefined) delete process.env.DATABASE_URL
    else process.env.DATABASE_URL = previousDb
    await rm(directory, { recursive: true, force: true })
  }
})

test('wechat resolves owner images and voice transcripts once and replies only to the latest message', async () => {
  const previousDb = process.env.DATABASE_URL
  process.env.DATABASE_URL = 'file::memory:'
  resetSqliteClient()
  const account = { accountId: 'bot', ownerId: 'owner', token: 'token', origin: 'https://ilinkai.weixin.qq.com' }
  const key = Buffer.alloc(16, 42)
  const cipher = createCipheriv('aes-128-ecb', key, null)
  const encrypted = Buffer.concat([cipher.update('sample image'), cipher.final()])
  const image = { type: 2, image_item: {
    media: { encrypt_query_param: 'download', aes_key: Buffer.from(key.toString('hex')).toString('base64') }
  } }
  const voice = { type: 3, voice_item: { text: '今天有什么任务' } }
  const msg = { message_id: '1', message_type: 1, from_user_id: 'owner', item_list: [image] }
  const controller = new AbortController()
  const typing: number[] = []
  let downloads = 0
  let replies = 0
  const received: string[] = []
  const client = createIlinkClient(async (url, init) => {
    if (url.pathname.endsWith('/getupdates')) {
      if (JSON.parse(String(init.body)).get_updates_buf) {
        return new Promise<Response>((_, reject) => {
          init.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
        })
      }
      return Response.json({ get_updates_buf: 'next', msgs: [
        msg, msg, { ...msg, message_id: '2', item_list: [voice] },
        { ...msg, message_id: '3', from_user_id: 'stranger' }
      ] })
    }
    if (url.pathname.endsWith('/getconfig')) return Response.json({ typing_ticket: 'ticket' })
    if (url.pathname.endsWith('/sendtyping')) typing.push(JSON.parse(String(init.body)).status)
    if (url.pathname.endsWith('/download')) {
      downloads++
      return new Response(encrypted)
    }
    if (url.pathname.endsWith('/sendmessage')) {
      replies++
      setTimeout(() => controller.abort(), 20)
    }
    return Response.json({ ret: 0 })
  })
  try {
    await runChannel(createWechatChannel(account, client), message => {
      received.push(message.images?.[0]?.toString() ?? message.text)
      return '收到'
    }, AbortSignal.any([controller.signal, AbortSignal.timeout(2500)]))
    expect(received).toEqual(['sample image', '今天有什么任务'])
    expect(typing).toEqual([1, 2])
    expect(downloads).toBe(1)
    expect(replies).toBe(1)
    const { rows } = await getSqliteClient().execute('SELECT media_json FROM channel_messages')
    expect(rows.map(row => row.media_json)).toEqual([null, null])
  } finally {
    resetSqliteClient()
    if (previousDb === undefined) delete process.env.DATABASE_URL
    else process.env.DATABASE_URL = previousDb
  }
})

test('typing uses the reply context, refreshes and cancels with the same ticket', async () => {
  const controller = new AbortController()
  const calls: Array<{ path: string; body: Record<string, unknown> }> = []
  const client = createIlinkClient(async (url, init) => {
    calls.push({ path: url.pathname, body: JSON.parse(String(init.body)) })
    if (calls.length === 3) controller.abort()
    return Response.json({ ret: 0, typing_ticket: 'ticket' })
  })
  const channel = createWechatChannel({
    accountId: 'bot', ownerId: 'owner', token: 'token', origin: 'https://ilinkai.weixin.qq.com'
  }, client)
  await channel.showTyping!({
    senderId: 'owner', conversationId: 'owner', externalId: '1', text: 'hi',
    replyContext: 'context', receivedAt: Date.now()
  }, AbortSignal.any([controller.signal, AbortSignal.timeout(6500)]))
  expect(calls[0]).toMatchObject({
    path: '/ilink/bot/getconfig', body: { ilink_user_id: 'owner', context_token: 'context' }
  })
  expect(calls.slice(1)).toMatchObject([1, 1, 2].map(status => ({
    path: '/ilink/bot/sendtyping', body: { ilink_user_id: 'owner', typing_ticket: 'ticket', status }
  })))
}, 8000)
