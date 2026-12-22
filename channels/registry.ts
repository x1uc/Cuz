import { createChannelManager } from './manager'
import { handlePiMessage } from './pi'
import { createTelegramDriver } from './providers/telegram/driver'
import { createWechatDriver } from './providers/wechat/driver'

export const channelManager = createChannelManager([
  createWechatDriver(handlePiMessage),
  createTelegramDriver(handlePiMessage)
  // 未来在此注册更多 IM 渠道驱动（如飞书、Discord 等）
])
