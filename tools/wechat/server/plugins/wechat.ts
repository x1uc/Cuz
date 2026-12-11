import { wechat } from '../lib/service'

export default defineNitroPlugin(async (nitro) => {
  nitro.hooks.hook('close', () => wechat.close())
  await wechat.start()
})
