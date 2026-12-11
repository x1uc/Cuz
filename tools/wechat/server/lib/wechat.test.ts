import { expect, test } from 'bun:test'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getSqliteClient } from '../../../../server/utils/sqlite'
import { runChannel } from '../../../../channels/worker'
import { bindWechat } from './binding'
import { loadWechatAccount, saveWechatAccount } from './credentials'
import { createIlinkClient } from './ilink'
import { createWechatChannel } from './plugin'
import { createWechatService } from './service'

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

test('stores cursor and large message IDs, resumes an unsent reply, and ignores replays', async () => {
  const previousDb = process.env.DATABASE_URL
  const directory = await mkdtemp(join(tmpdir(), 'workbench-wechat-'))
  const dbPath = join(directory, 'app.db')
  const accountPath = join(directory, 'account.json')
  process.env.DATABASE_URL = `file:${dbPath}`
  const account = {
    accountId: 'bot', ownerId: 'owner', token: 'token', origin: 'https://ilinkai.weixin.qq.com'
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

    const { promise: polled, resolve: onPoll } = Promise.withResolvers<string>()
    let stopped = false
    const appClient = createIlinkClient((_url, init) => new Promise((_resolve, reject) => {
      onPoll(JSON.parse(String(init.body)).get_updates_buf)
      init.signal?.addEventListener('abort', () => {
        stopped = true
        reject(init.signal?.reason)
      }, { once: true })
    }))
    const service = createWechatService(accountPath, handle, appClient)
    try {
      await writeFile(accountPath, JSON.stringify(account), { mode: 0o600 })
      await service.start()
      expect(service.status()).toEqual({ state: 'bound' })
      expect(await polled).toBe('next')
      expect(await loadWechatAccount(accountPath)).toEqual(account)
      expect((await stat(dbPath)).mode & 0o777).toBe(0o600)
      await expect(stat(accountPath)).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      await service.close()
    }
    expect(stopped).toBe(true)

    const rebound = { ...account, token: 'new-token' }
    await saveWechatAccount(rebound)
    await writeFile(accountPath, JSON.stringify(account), { mode: 0o600 })
    expect(await loadWechatAccount(accountPath)).toEqual(rebound)
    expect((await stat(accountPath)).isFile()).toBe(true)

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
    getSqliteClient().close()
    if (previousDb === undefined) delete process.env.DATABASE_URL
    else process.env.DATABASE_URL = previousDb
    await rm(directory, { recursive: true, force: true })
  }
})
