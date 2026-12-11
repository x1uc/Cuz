import { z } from 'zod'
import { wechat } from '../lib/service'

const action = z.discriminatedUnion('action', [
  z.object({ action: z.literal('bind') }),
  z.object({ action: z.literal('pin'), pin: z.string().regex(/^\d{1,12}$/) })
])

export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store')
  if (event.method === 'GET') return wechat.status()
  if (event.method !== 'POST') {
    setHeader(event, 'Allow', 'GET, POST')
    throw createError({ statusCode: 405 })
  }
  if (getHeader(event, 'x-workbench-request') !== 'wechat' || getHeader(event, 'sec-fetch-site') === 'cross-site') {
    throw createError({ statusCode: 403 })
  }
  const { success, data } = action.safeParse(await readBody(event))
  if (!success) throw createError({ statusCode: 400, statusMessage: 'Invalid WeChat action' })
  if (data.action === 'bind') {
    wechat.bind()
  } else if (!wechat.sendPin(data.pin)) {
    throw createError({ statusCode: 409, statusMessage: 'WeChat is not waiting for a PIN' })
  }
  return wechat.status()
})
