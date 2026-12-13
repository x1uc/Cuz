import { z } from 'zod'
import { channelManager } from '../../../channels/registry'
import { ChannelActionError } from '../../../channels/types'

const bodySchema = z.object({
  defaultChannelId: z.string().min(1).nullable()
})

export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store')
  if (getHeader(event, 'x-workbench-request') !== 'channels' || getHeader(event, 'sec-fetch-site') === 'cross-site') {
    throw createError({ statusCode: 403 })
  }

  const parsed = bodySchema.safeParse(await readBody(event))
  if (!parsed.success) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid channel settings payload' })
  }

  try {
    return await channelManager.setDefaultChannel(parsed.data.defaultChannelId)
  } catch (error) {
    if (error instanceof ChannelActionError) {
      throw createError({ statusCode: error.statusCode, statusMessage: error.message })
    }
    throw error
  }
})
