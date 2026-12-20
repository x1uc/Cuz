import { ModelRuntime } from '@earendil-works/pi-coding-agent'
import { InMemoryCredentialStore } from '@earendil-works/pi-ai'

export async function createWorkbenchModel() {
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
  return { modelRuntime, model }
}
