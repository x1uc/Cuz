import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import type { SerializedTaskItem } from './engine'

export type AgendaTask = Pick<
  SerializedTaskItem,
  'id' | 'title' | 'notes' | 'status' | 'remindTime' | 'taskDate' | 'weekdayLabel'
>

export interface AgendaTarget {
  taskDate: string
  weekdayLabel: string
  id?: string | null
  ids?: string[]
}

const CANDIDATE_BROWSER_PATHS = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable'
]

function resolveChromeExecutable(): string | undefined {
  const configured = process.env.CHROME_PATH?.trim()
  if (configured) {
    if (!existsSync(configured)) {
      throw new Error(`指定的 CHROME_PATH 不存在：${configured}`)
    }
    return configured
  }

  for (const candidate of CANDIDATE_BROWSER_PATHS) {
    if (existsSync(candidate)) return candidate
  }
  return undefined
}

export async function renderAgenda(tasks: AgendaTask[], current: AgendaTarget): Promise<Buffer> {
  const rows = tasks.filter(
    task => task.status !== 'cancelled' && task.taskDate === current.taskDate
  )
  const templateUrl = `${pathToFileURL(resolve(process.cwd(), 'tools/tasks/server/lib/dailyAgenda.html')).href}?render=1`
  const executablePath = resolveChromeExecutable()

  const browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
    args: ['--no-sandbox', '--disable-dev-shm-usage']
  })

  try {
    const context = await browser.newContext({
      viewport: { width: 600, height: 100 },
      deviceScaleFactor: 2
    })
    const page = await context.newPage()
    await page.goto(templateUrl, { waitUntil: 'load' })
    await page.evaluate(async (payload) => {
      const render = (window as unknown as {
        renderAgenda?: (data: { rows: AgendaTask[]; current: AgendaTarget }) => Promise<void>
      }).renderAgenda
      if (!render) throw new Error('日程模板未提供 renderAgenda 函数。')
      await render(payload)
    }, { rows, current })

    const png = await page.screenshot({ type: 'png', fullPage: true })
    return Buffer.from(png)
  } finally {
    await browser.close()
  }
}
