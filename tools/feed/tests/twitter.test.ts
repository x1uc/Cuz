import { expect, test } from 'bun:test'
import { fetchTweet, tweetId } from '../server/lib/twitter'

const id = '1900000000000000001'
const photo = { url: 'https://pbs.twimg.com/media/example.jpg' }
const video = { url: 'https://video.twimg.com/ext_tw_video/example.mp4?tag=1' }
const tweet = {
  id,
  text: '原文\n第二行',
  created_timestamp: 1700000000,
  author: { name: '作者', screen_name: 'example' }
}

test('preserve exact Twitter IDs and accept only status links', () => {
  expect(tweetId(id)).toBe(id)
  expect(tweetId(`https://twitter.com/example/status/${id}/photo/2`)).toBe(id)
  expect(tweetId(`https://x.com/i/web/status/${id}?s=20`)).toBe(id)
  expect(() => tweetId('https://example.com/x.com/user/status/123')).toThrow()
  expect(() => tweetId('https://twitter.com/example')).toThrow()
})

test('fetch only by ID and preserve original text and media order', async () => {
  const post = await fetchTweet(`https://x.com/other/status/${id}?s=20`, async url => {
    expect(url).toBe(`https://api.fxtwitter.com/status/${id}`)
    return Response.json({ tweet: { ...tweet, media: { all: [video, photo], photos: [photo] } } })
  })
  expect(post).toMatchObject({
    source: 'twitter', sourceRef: id, sourceUrl: `https://x.com/example/status/${id}`,
    authorName: '作者', authorHandle: '@example', content: tweet.text,
    metadata: { tweetedAt: '2023-11-14T22:13:20.000Z' },
    attachments: [video, photo]
  })
  const legacy = await fetchTweet(id, async () => Response.json({ tweet: { ...tweet, media: { photos: [photo] } } }))
  expect(legacy.attachments).toEqual([photo])
})

test('unavailable or mismatched tweets and non-Twitter media cannot be imported', async () => {
  await expect(fetchTweet(id, async () => new Response(null, { status: 404 }))).rejects.toThrow('未公开')
  for (const invalid of [
    { ...tweet, id: '123' },
    { ...tweet, author: { ...tweet.author, avatar_url: '/local/file' } },
    { ...tweet, media: { all: [{ url: 'http://localhost/private' }] } }
  ]) {
    await expect(fetchTweet(id, async () => Response.json({ tweet: invalid }))).rejects.toThrow('推文信息')
  }
})
