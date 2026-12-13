import { channelManager } from '../../../channels/registry'

export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store')
  return await channelManager.overview()
})
