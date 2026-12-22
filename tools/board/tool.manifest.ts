import type { ToolManifest } from '../../app/types/tool'

const manifest: ToolManifest = {
  id: 'board',
  name: '任务看板',
  summary: '个人任务看板，按优先级与创建时间排序，支持图片附件，随时记录接的活防遗忘',
  route: '/tools/board',
  order: 3,
  avatar: {
    bg: '#C85A17',
    fg: '#FFFFFF',
    icon: [
      { tag: 'rect', attrs: { x: 4, y: 4, width: 4, height: 16 } },
      { tag: 'rect', attrs: { x: 10, y: 4, width: 4, height: 11 } },
      { tag: 'rect', attrs: { x: 16, y: 4, width: 4, height: 7 } }
    ]
  }
}

export default manifest
