import { channelManager } from '../../channels/registry'

export default defineNitroPlugin(async (nitro) => {
  nitro.hooks.hook('close', () => channelManager.close())
  await channelManager.start()
})
