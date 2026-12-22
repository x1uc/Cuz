import type { ToolManifest } from '../../app/types/tool'

const manifest: ToolManifest = {
  id: 'tasks',
  name: '日程提醒',
  summary: '周一至周日任务模板、单日临时任务与 AI 定时提醒',
  route: '/tools/tasks',
  order: 2,
  avatar: {
    bg: '#1E6F5C',
    fg: '#FFFFFF',
    icon: [
      { tag: 'rect', attrs: { x: 4, y: 4, width: 16, height: 16 } },
      { tag: 'polyline', attrs: { points: '8.5 12 11 14.5 16 9.5' } }
    ]
  }
}

export default manifest
