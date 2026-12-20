import { expect, test } from 'bun:test'
import { generateTweetInsight } from '../server/lib/tweetInsight'

test('tweet insights distinguish the original from the collector’s question and run without tools', async () => {
  const original = { ...process.env }
  const inputs: Record<string, unknown>[] = []
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(request) {
      const body = await request.json()
      const message = body.messages.find((entry: { role: string }) => entry.role === 'user')
      const text = typeof message.content === 'string' ? message.content : message.content[0].text
      inputs.push({ ...JSON.parse(text), tools: body.tools })
      const chunk = {
        id: 'test', object: 'chat.completion.chunk', model: body.model, created: 1,
        choices: [{ index: 0, delta: { role: 'assistant', content: '分析结果' }, finish_reason: 'stop' }]
      }
      return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n', {
        headers: { 'Content-Type': 'text/event-stream' }
      })
    }
  })
  const post = { content: '不改动的推文原文', authorHandle: '@example', attachments: [], metadata: null }
  try {
    Object.assign(process.env, {
      CUZ_AI_MODEL: 'test-model', CUZ_AI_BASE_URL: server.url.href + 'v1', CUZ_AI_API_KEY: 'test'
    })
    for (const comment of [undefined, '这个观点有什么局限？']) {
      const insight = await generateTweetInsight(post, comment, [])
      expect(insight.aiInsight).toBe('分析结果')
      expect(insight.aiInsightModel).toBe('test-model')
      expect(insight.aiInsightAt).toBeInstanceOf(Date)
    }
    expect(inputs).toHaveLength(2)
    expect(inputs[0]).not.toHaveProperty('user_comment')
    expect(inputs[1]).toMatchObject({ text: post.content, user_comment: '这个观点有什么局限？' })
    expect(inputs[1]?.tools).toBeUndefined()
  } finally {
    server.stop(true)
    for (const key of ['CUZ_AI_MODEL', 'CUZ_AI_BASE_URL', 'CUZ_AI_API_KEY']) {
      if (original[key] === undefined) delete process.env[key]
      else process.env[key] = original[key]
    }
  }
})
