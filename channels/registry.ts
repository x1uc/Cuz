import { createChannelManager } from './manager'
import { handlePiMessage } from './pi'
import { createWechatDriver } from './providers/wechat/driver'

export const channelManager = createChannelManager([
  createWechatDriver(handlePiMessage)
  // 未来在此注册更多 IM 渠道驱动（如飞书、Telegram、Discord 等）
])
