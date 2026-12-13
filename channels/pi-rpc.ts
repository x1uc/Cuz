import { spawn } from 'node:child_process'

interface RpcEvent {
  type: string
  success?: boolean
  toolCallId?: string
  message?: {
    role: string
    toolCallId?: string
    stopReason?: string
    content: { type: string; text?: string }[]
  }
}

export async function promptPi(
  executable: string, args: string[], env: NodeJS.ProcessEnv,
  prompt: { message: string; images: { type: 'image'; data: string; mimeType: string }[] },
  signal: AbortSignal, interrupt?: AbortSignal
) {
  signal.throwIfAborted()
  const child = spawn(executable, ['--mode', 'rpc', ...args], { env })
  child.stderr.resume()
  let persisted = false
  let cancelling = false
  let settled = false
  let failure: Error | undefined
  let reply = ''
  const tools = new Set<string>()
  const closed = new Promise<void>(resolve => child.once('close', () => resolve()))
  let watchdog: ReturnType<typeof setTimeout> | undefined
  function terminate(error: Error) {
    failure ??= error
    child.kill('SIGKILL')
  }
  function close() {
    if (!child.stdin.writableEnded) child.stdin.end()
    watchdog ??= setTimeout(() => terminate(new Error('Pi shutdown timeout')), 5000)
  }
  function cancel() {
    // Keep the user message and any admitted tool results in the session before aborting.
    if (settled || cancelling || !persisted || tools.size || !(interrupt?.aborted || signal.aborted)) return
    cancelling = true
    child.stdin.write('{"type":"abort","id":"interrupt"}\n')
    watchdog = setTimeout(() => terminate(new Error('Pi abort timeout')), 5000)
  }
  function receive(event: RpcEvent) {
    if (event.type === 'response' && !event.success) {
      failure = new Error('Pi RPC command failed')
      close()
    }
    if (event.type === 'tool_execution_start' && event.toolCallId) tools.add(event.toolCallId)
    if (event.type === 'message_end') {
      const message = event.message
      if (message?.role === 'user') persisted = true
      if (message?.role === 'toolResult' && message.toolCallId) tools.delete(message.toolCallId)
      if (message?.role === 'assistant' && message.stopReason !== 'error') {
        reply = message.content.filter(part => part.type === 'text').map(part => part.text).join('').trim()
      }
      cancel()
    }
    if (event.type === 'agent_settled') {
      settled = true
      close()
    }
  }
  const timeout = setTimeout(() => terminate(new Error('Pi timeout')), 120_000)
  child.on('error', terminate)
  child.stdin.on('error', error => { if (!settled) terminate(error) })
  signal.addEventListener('abort', cancel)
  interrupt?.addEventListener('abort', cancel)
  try {
    child.stdin.write(JSON.stringify({ type: 'prompt', id: 'input', ...prompt }) + '\n')
    child.stdout.setEncoding('utf8')
    let buffer = ''
    for await (const chunk of child.stdout) {
      buffer += chunk
      const lines = buffer.split('\n')
      buffer = lines.pop()!
      for (const line of lines) if (line.trim()) receive(JSON.parse(line))
    }
    await closed
    signal.throwIfAborted()
    if (failure) throw failure
    if (!settled) throw new Error('Pi exited before settling')
    return reply
  } finally {
    if (!settled && !failure) child.kill('SIGKILL')
    await closed
    clearTimeout(timeout)
    clearTimeout(watchdog)
    signal.removeEventListener('abort', cancel)
    interrupt?.removeEventListener('abort', cancel)
  }
}
