import { z } from 'zod'
import { channelManager } from '../../../../channels/registry'
import { ChannelActionError } from '../../../../channels/types'

const testActionSchema = z.object({
  action: z.literal('test'),
  text: z.string().trim().min(1).max(1000).optional()
})

export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store')
  if (getHeader(event, 'x-workbench-request') !== 'channels' || getHeader(event, 'sec-fetch-site') === 'cross-site') {
    throw createError({ statusCode: 403 })
  }

  const id = getRouterParam(event, 'id')?.trim()
  if (!id) {
    throw createError({ statusCode: 400, statusMessage: 'Missing channel id' })
  }

  const body = await readBody(event)
  if (body && typeof body === 'object' && 'action' in body && body.action === 'test') {
    const parsedTest = testActionSchema.safeParse(body)
    if (!parsedTest.success) {
      throw createError({ statusCode: 400, statusMessage: 'Invalid test message payload' })
    }
    const delivery = await channelManager.send({
      target: id,
      text: parsedTest.data.text ?? '这是一条来自 Personal Workbench 的测试推送消息。',
      source: 'system'
    })
    return {
      overview: await channelManager.overview(),
      delivery
    }
  }

  try {
    await channelManager.dispatchAction(id, body)
    return {
      overview: await channelManager.overview()
    }
  } catch (error) {
    if (error instanceof ChannelActionError) {
      throw createError({ statusCode: error.statusCode, statusMessage: error.message })
    }
    throw error
  }
})
