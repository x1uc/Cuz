import type { ToolManifest } from '../../app/types/tool'

const manifest: ToolManifest = {
  id: 'wechat',
  name: '微信',
  summary: '扫码绑定微信 ClawBot',
  route: '/tools/wechat',
  order: 3,
  avatar: { bg: '#17844D', fg: '#FFFFFF', monogram: '微' }
}

export default manifest
