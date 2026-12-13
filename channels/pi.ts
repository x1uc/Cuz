import { createHash } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import {
  createAgentSessionFromServices,
  createAgentSessionRuntime,
  createAgentSessionServices,
  createMcpExtension,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type AgentSessionEvent,
  type ExtensionFactory
} from '@earendil-works/pi-coding-agent'
import { InMemoryCredentialStore } from '@earendil-works/pi-ai'
import { openMediaTurn, type ChannelFile } from './attachments'
import type { MessageHandler } from './types'

// Pi's MCP extension resolves its own credential and log paths via this variable.
const agentDir = resolve('data/agent')
process.env.PI_CODING_AGENT_DIR = agentDir

const CHANNEL_LABELS: Record<string, string> = {
  wechat: '微信',
  feishu: '飞书',
  telegram: 'Telegram',
  discord: 'Discord'
}

const systemPrompt = [
  '你是个人工作台的消息助手。',
  '整个个人工作台依赖 MCP 工具，请仔细阅读 MCP 工具的描述，按 MCP 工具的说明查询或执行用户明确要求的操作。',
].join('\n')

export interface PiPromptImage {
  type: 'image'
  data: string
  mimeType: string
}

export interface PiSessionLike {
  subscribe(listener: (event: AgentSessionEvent) => void): () => void
  prompt(
    text: string,
    options?: { images?: PiPromptImage[]; expandPromptTemplates?: boolean }
  ): Promise<void>
  abort(): Promise<void>
}

export async function promptWithSession(
  session: PiSessionLike,
  prompt: { message: string; images: PiPromptImage[] },
  signal: AbortSignal,
  interrupt?: AbortSignal,
  timeoutMs = 120_000
): Promise<string> {
  signal.throwIfAborted()
  let persisted = false
  let cancelling = false
  let settled = false
  let reply = ''
  const tools = new Set<string>()

  function cancel() {
    // Keep the user message and any admitted tool results in the session before aborting.
    if (settled || cancelling || !persisted || tools.size || !(interrupt?.aborted || signal.aborted)) return
    cancelling = true
    void session.abort().catch(() => {})
  }

  const unsubscribe = session.subscribe((event) => {
    if (event.type === 'tool_execution_start' && event.toolCallId) tools.add(event.toolCallId)
    if (event.type === 'message_end') {
      const message = event.message
      if (message?.role === 'user') persisted = true
      if (message?.role === 'toolResult' && 'toolCallId' in message && message.toolCallId) tools.delete(message.toolCallId)
      if (message?.role === 'assistant' && message.stopReason !== 'error' && Array.isArray(message.content)) {
        reply = message.content
          .filter((part): part is { type: 'text'; text: string } => part.type === 'text' && typeof part.text === 'string')
          .map((part) => part.text)
          .join('')
          .trim()
      }
      cancel()
    }
    if (event.type === 'agent_settled') settled = true
  })

  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      void session.abort().catch(() => {})
      reject(new Error('Pi timeout'))
    }, timeoutMs)
  })

  signal.addEventListener('abort', cancel)
  interrupt?.addEventListener('abort', cancel)
  try {
    await Promise.race([
      session.prompt(prompt.message, {
        images: prompt.images.length ? prompt.images : undefined,
        expandPromptTemplates: false
      }),
      timeout
    ])
    signal.throwIfAborted()
    return reply
  } finally {
    clearTimeout(timer)
    unsubscribe()
    signal.removeEventListener('abort', cancel)
    interrupt?.removeEventListener('abort', cancel)
  }
}

async function promptPiInProcess(options: {
  sessionDir: string
  sessionPath: string
  disableTools: boolean
  mcpUrl: string
  turnToken: string
  prompt: { message: string; images: PiPromptImage[] }
  signal: AbortSignal
  interrupt?: AbortSignal
}) {
  const { sessionDir, sessionPath, disableTools, mcpUrl, turnToken, prompt, signal, interrupt } = options
  signal.throwIfAborted()
  const cwd = process.cwd()
  const { CUZ_AI_BASE_URL: baseUrl, CUZ_AI_MODEL: id, CUZ_AI_API_KEY } = process.env
  if (!baseUrl || !id || !CUZ_AI_API_KEY) {
    throw new Error('请设置 CUZ_AI_BASE_URL、CUZ_AI_MODEL 和 CUZ_AI_API_KEY')
  }
  const modelRuntime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    refreshOnCreate: false
  })
  modelRuntime.registerProvider('cuz', {
    api: 'openai-completions',
    baseUrl,
    apiKey: '$CUZ_AI_API_KEY',
    models: [{
      id, name: id, input: ['text', 'image'], reasoning: true,
      contextWindow: 1_000_000, maxTokens: 262_144,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
    }]
  })
  const model = modelRuntime.getModel('cuz', id)!

  const sessionManager = SessionManager.open(sessionPath, sessionDir, cwd)
  const extensionFactories: ExtensionFactory[] = disableTools
    ? []
    : [
        createMcpExtension({ loadConfig: () => ({ servers: [], errors: [] }) }),
        (pi) => {
          pi.registerMcpServer('cindypivot_workbench', {
            type: 'streamable-http',
            url: mcpUrl,
            headers: { 'x-workbench-turn': turnToken },
            exposure: 'direct'
          })
        }
      ]

  const runtime = await createAgentSessionRuntime(
    async ({ cwd: runtimeCwd, agentDir: runtimeAgentDir, sessionManager: runtimeSessionManager, sessionStartEvent }) => {
      const services = await createAgentSessionServices({
        cwd: runtimeCwd,
        agentDir: runtimeAgentDir,
        settingsManager: SettingsManager.inMemory(),
        modelRuntime,
        resourceLoaderOptions: {
          noExtensions: true,
          noSkills: true,
          noPromptTemplates: true,
          noThemes: true,
          noContextFiles: true,
          appendSystemPrompt: [systemPrompt],
          extensionFactories
        }
      })
      const created = await createAgentSessionFromServices({
        services,
        model,
        sessionManager: runtimeSessionManager,
        sessionStartEvent,
        ...(disableTools
          ? { noTools: 'all' as const }
          : { tools: ['mcp__cindypivot_workbench__*'] })
      })
      return {
        ...created,
        services,
        diagnostics: services.diagnostics
      }
    },
    { cwd, agentDir, sessionManager }
  )

  try {
    signal.throwIfAborted()
    await runtime.session.bindExtensions({
      mode: 'print',
      onError: (err) => console.warn('[pi] 扩展错误', err.extensionPath, err.error)
    })
    signal.throwIfAborted()
    return await promptWithSession(runtime.session, prompt, signal, interrupt)
  } finally {
    await runtime.dispose()
  }
}

function imageExtension(image: Buffer) {
  if (image.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'png'
  if (image[0] === 255 && image[1] === 216 && image[2] === 255) return 'jpg'
  if (image.toString('ascii', 0, 3) === 'GIF') return 'gif'
  if (image.toString('ascii', 0, 4) === 'RIFF' && image.toString('ascii', 8, 12) === 'WEBP') return 'webp'
  return undefined
}

export const handlePiMessage: MessageHandler = async (message, signal, context) => {
  const { channelId, accountId, conversationId } = message
  const session = createHash('sha256').update(JSON.stringify([channelId, accountId, conversationId])).digest('hex')
  const { text, images = [], recordings = [] } = message
  const imageOnly = images.length > 0 && !text.trim() && !recordings.length
  signal.throwIfAborted()
  const port = process.env.NITRO_PORT || process.env.PORT || '3000'
  const url = process.env.WORKBENCH_MCP_URL || `http://127.0.0.1:${port}/api/mcp`
  const channelLabel = CHANNEL_LABELS[channelId] ?? channelId

  const sessions = resolve('data/pi-sessions')
  const sessionPath = join(sessions, session + '.jsonl')
  let mediaTurn: ReturnType<typeof openMediaTurn> | undefined
  try {
    await mkdir(sessions, { recursive: true, mode: 0o700 })
    const inputImages: PiPromptImage[] = []
    const attachments: ChannelFile[] = []
    for (const image of images) {
      const extension = imageExtension(image)
      if (!extension) return '暂时无法读取这张图片，请发送 JPG、PNG、GIF 或 WebP 图片。'
      inputImages.push({ type: 'image' as const, data: image.toString('base64'), mimeType: extension === 'jpg' ? 'image/jpeg' : 'image/' + extension })
      attachments.push({ filename: `image-${attachments.length + 1}.${extension}`, data: image })
    }
    for (const [index, recording] of recordings.entries()) {
      attachments.push({
        filename: `voice-${index + 1}.wav`,
        data: recording.wav,
        transcript: recording.transcript,
        original: { data: recording.original, filename: recording.filename }
      })
    }
    const previousCount = context?.files.length ?? 0
    mediaTurn = openMediaTurn(session, attachments, message.missingVoice, context)
    const { token, mediaId } = mediaTurn
    const prompt = [
      previousCount && `本轮已有 ${previousCount} 个未回复附件，保存时由工作台自动附加，请勿重复引用。`,
      mediaId && `工作台附件编号 mediaId=${mediaId}（${images.length} 张图片，${recordings.length} 段录音）`,
      message.missingVoice && `${channelLabel}只提供了可用的转写，原录音不可用，请告知用户。`,
      text.trim() && `${channelLabel}消息正文：\n${text.trim()}`
    ].filter(Boolean).join('\n')
    const reply = await promptPiInProcess({
      sessionDir: sessions,
      sessionPath,
      disableTools: imageOnly || Boolean(context?.interrupt.aborted),
      mcpUrl: url,
      turnToken: token,
      prompt: { message: prompt, images: inputImages },
      signal,
      interrupt: context?.interrupt
    })
    if (context?.interrupt.aborted) return null
    if (context && mediaTurn?.replyImage) {
      context.replyImage = mediaTurn.replyText
        ? { ...mediaTurn.replyImage, imageOnly: false }
        : mediaTurn.replyImage
    }
    if (imageOnly && reply) return '收到'
    return mediaTurn.replyText || reply || 'Pi 没有返回回复。'
  } catch (error) {
    signal.throwIfAborted()
    if (mediaTurn?.replyText) {
      if (context && mediaTurn.replyImage) {
        context.replyImage = { ...mediaTurn.replyImage, imageOnly: false }
      }
      return mediaTurn.replyText
    }
    const reason = error instanceof Error ? error.message : String(error)
    console.warn('[pi] 消息处理失败', process.env.CUZ_AI_API_KEY ? reason.replaceAll(process.env.CUZ_AI_API_KEY, '[redacted]') : reason)
    return 'Pi 未能完成这条消息。如果请求涉及写入，请先在工作台确认结果。'
  } finally {
    if (mediaTurn?.filesConsumed && context) {
      context.files = []
      context.missingVoice = false
    }
    mediaTurn?.close()
  }
}
