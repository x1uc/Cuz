import { z } from 'zod'

export function tweetId(input: string): string {
  const value = input.trim()
  if (/^[1-9]\d{0,19}$/.test(value)) return value
  const match = value.match(/^https?:\/\/(?:(?:www|mobile)\.)?(?:twitter\.com|x\.com)\/(?:[\w]+|i\/web)\/status\/([1-9]\d{0,19})(?:[/?#]|$)/i)
  if (!match) throw new Error('请提供数字推文 ID 或 X/Twitter 帖子链接。')
  return match[1]!
}

const mediaUrl = z.url({ protocol: /^https$/, hostname: /^(pbs|video)\.twimg\.com$/ })

const mediaItems = z.array(z.object({ url: mediaUrl }))

const tweetSchema = z.object({
  id: z.string(),
  text: z.string(),
  created_timestamp: z.number(),
  author: z.object({
    name: z.string(),
    screen_name: z.string().regex(/^\w+$/),
    avatar_url: mediaUrl.nullish()
  }),
  media: z.object({
    all: mediaItems.optional(),
    photos: mediaItems.optional(),
    videos: mediaItems.optional()
  }).nullish()
})

export async function fetchTweet(input: string, request: (url: string, init: RequestInit) => Promise<Response> = fetch) {
  const id = tweetId(input)
  const response = await request(`https://api.fxtwitter.com/status/${id}`, {
    signal: AbortSignal.timeout(12000),
    redirect: 'error'
  })
  if (response.status === 404 || response.status === 401 || response.status === 403) {
    throw new Error('找不到这条推文，或原帖未公开。')
  }
  if (!response.ok) throw new Error(`推文服务暂不可用（HTTP ${response.status}）。`)
  const payload = await response.json()
  const parsed = tweetSchema.safeParse(payload.tweet)
  if (!parsed.success || parsed.data.id !== id) throw new Error('未能获取完整的推文信息。')
  const post = parsed.data
  const media = post.media
  return {
    source: 'twitter',
    sourceRef: id,
    sourceUrl: `https://x.com/${post.author.screen_name}/status/${id}`,
    authorName: post.author.name,
    authorHandle: '@' + post.author.screen_name,
    authorAvatar: post.author.avatar_url ?? undefined,
    content: post.text,
    metadata: { tweetedAt: new Date(post.created_timestamp * 1000).toISOString() },
    attachments: media?.all ?? [...(media?.photos ?? []), ...(media?.videos ?? [])]
  }
}
