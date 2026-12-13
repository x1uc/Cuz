import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { MessageHandler } from './types'

const CHANNEL_LABELS: Record<string, string> = {
  wechat: '微信',
  feishu: '飞书',
  telegram: 'Telegram',
  discord: 'Discord'
}

const systemPrompt = [
  '你是个人工作台的消息助手。用简洁的中文回答。',
  '涉及工作台中的任务、提醒或时间线时，使用工作台 MCP 工具查询或执行用户明确要求的操作。',
  '工具调用失败时，说明结果未确认。'
].join('\n')

export const handlePiMessage: MessageHandler = async ({ channelId, text }, signal) => {
  signal.throwIfAborted()
  const userExecutable = join(homedir(), '.local', 'bin', 'pi')
  const executable = process.env.WORKBENCH_PI_EXECUTABLE || (existsSync(userExecutable) ? userExecutable : 'pi')
  const port = process.env.NITRO_PORT || process.env.PORT || '3000'
  const url = process.env.WORKBENCH_MCP_URL || `http://127.0.0.1:${port}/api/mcp`
  const channelLabel = CHANNEL_LABELS[channelId] ?? channelId

  try {
    const reply = await new Promise<string>((resolveReply, reject) => {
      const child = execFile(executable, [
        '--print', '--no-session', '--no-approve',
        '--no-extensions', '--extension', 'builtin:mcp',
        '--extension', resolve('channels/pi-workbench.mjs'),
        '--no-context-files', '--no-skills', '--no-prompt-templates',
        '--tools', 'mcp__cindypivot_workbench__*',
        '--append-system-prompt', systemPrompt
      ], {
        env: { ...process.env, WORKBENCH_MCP_URL: url },
        signal,
        timeout: 120_000,
        maxBuffer: 512 * 1024,
        killSignal: 'SIGKILL'
      }, (error, stdout) => {
        if (error) reject(error)
        else resolveReply(stdout.trim())
      })
      child.stdin?.on('error', reject)
      child.stdin?.end(`${channelLabel}消息正文：\n${text}`)
    })
    return reply || 'Pi 没有返回回复。'
  } catch (error) {
    signal.throwIfAborted()
    // Treat an interrupted agent turn as final: a write tool may already have run.
    const code = error instanceof Error && 'code' in error ? error.code : undefined
    console.warn('[pi] 消息处理失败', code ?? '调用未完成')
    return 'Pi 未能完成这条消息。如果请求涉及写入，请先在工作台确认结果。'
  }
}
