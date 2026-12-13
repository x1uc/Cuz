import { execFile } from 'node:child_process'
import { createDecipheriv } from 'node:crypto'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import type { VoiceRecording } from '../../types'

const run = promisify(execFile)
const media = z.object({
  full_url: z.string().optional(),
  encrypt_query_param: z.string().optional(),
  aes_key: z.string().optional()
})
const items = z.array(z.discriminatedUnion('type', [
  z.object({ type: z.literal(2), image_item: z.object({
    media: media.optional(), thumb_media: media.optional(), aeskey: z.string().optional()
  }) }),
  z.object({ type: z.literal(3), voice_item: z.object({
    media: media.optional(), text: z.string().optional(), encode_type: z.number().optional(), sample_rate: z.number().optional()
  }) }),
  z.object({ type: z.literal(4), file_item: z.object({ media, file_name: z.string() }) })
])).max(8)

export function parseItems(raw: unknown[]) {
  const lines: string[] = []
  const attachments: unknown[] = []
  for (const item of raw) {
    const parsed = z.object({
      type: z.number(),
      text_item: z.object({ text: z.string() }).optional(),
      voice_item: z.object({ text: z.string().optional() }).optional(),
      file_item: z.object({ file_name: z.string().optional() }).optional()
    }).safeParse(item)
    if (!parsed.success) continue
    const part = parsed.data
    if (part.type === 1 && part.text_item) lines.push(part.text_item.text)
    if (part.type === 3 && part.voice_item?.text?.trim()) lines.push(part.voice_item.text)
    if (part.type === 2 || part.type === 3 ||
      (part.type === 4 && /\.(mp3|wav|m4a|aac|ogg|opus|flac|amr|silk)$/i.test(part.file_item?.file_name ?? ''))) {
      attachments.push(item)
    }
  }
  return { text: lines.join('\n'), media: attachments.length ? attachments : undefined }
}

type Fetcher = (url: URL, init: RequestInit) => Promise<Response>

async function download(ref: z.infer<typeof media> | undefined, fetcher: Fetcher, signal: AbortSignal, hex?: string) {
  if (!ref?.full_url && !ref?.encrypt_query_param) throw new Error('缺少附件地址')
  const url = new URL(ref.full_url || 'https://novac2c.cdn.weixin.qq.com/c2c/download')
  if (!ref.full_url) url.searchParams.set('encrypted_query_param', ref.encrypt_query_param!)
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.weixin.qq.com') || url.username || url.password || url.port) {
    throw new Error('附件地址无效')
  }
  const response = await fetcher(url, {
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(25000)])
  })
  if (!response.ok || !response.body) throw new Error('微信附件下载失败')
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > 20 * 1024 * 1024) throw new Error('附件超过 20 MB')
      chunks.push(value)
    }
  } finally {
    await reader.cancel()
  }
  const data = Buffer.concat(chunks)
  if (!hex && !ref.aes_key) return data
  const encoded = hex || ref.aes_key!
  const decoded = /^[a-f\d]{32}$/i.test(encoded) ? Buffer.from(encoded, 'hex') : Buffer.from(encoded, 'base64')
  const key = decoded.length === 32 ? Buffer.from(decoded.toString(), 'hex') : decoded
  const cipher = createDecipheriv('aes-128-ecb', key, null)
  return Buffer.concat([cipher.update(data), cipher.final()])
}

async function prepareVoice(data: Buffer, signal: AbortSignal, encoding?: number, sampleRate?: number, text?: string) {
  const dir = await mkdtemp(join(tmpdir(), 'cuz-voice-'))
  const input = join(dir, 'input')
  const wav = join(dir, 'voice.wav')
  try {
    const silk = encoding === 6 || data.subarray(0, 10).includes('#!SILK')
    if (silk) {
      const { decode } = await import('silk-wasm')
      data = Buffer.from((await decode(data, 16000)).data)
    }
    await writeFile(input, data)
    const format = silk || encoding === 1
      ? ['-f', 's16le', '-ar', String(silk ? 16000 : sampleRate || 16000), '-ac', '1'] : []
    await run('ffmpeg', ['-nostdin', '-v', 'error', '-protocol_whitelist', 'file',
      '-format_whitelist', 'wav,mp3,mov,ogg,flac,aac,amr,s16le', ...format,
      '-i', input, '-vn', '-ar', '16000', '-ac', '1', '-t', '301', wav], { signal, timeout: 30000 })
    if ((await stat(wav)).size > 300 * 32000 + 1024) throw new Error('音频超过五分钟')
    const audio = await readFile(wav)
    if (text?.trim()) return { wav: audio, transcript: text.trim() }
    const { stdout } = await run('whisper-cli', [
      '-m', process.env.WORKBENCH_WHISPER_MODEL || 'data/ggml-small-q5_1.bin',
      '-l', 'zh', '-np', '-nt', '-f', wav
    ], { signal, timeout: 120000 })
    if (!stdout.trim()) throw new Error('语音为空')
    return { wav: audio, transcript: stdout.trim() }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

export async function resolveMedia(raw: unknown[], fetcher: Fetcher, signal: AbortSignal) {
  const images: Buffer[] = []
  const transcripts: string[] = []
  const recordings: VoiceRecording[] = []
  let missingVoice = false
  for (const item of items.parse(raw)) {
    if (item.type === 2) {
      const image = item.image_item
      images.push(await download(image.media ?? image.thumb_media, fetcher, signal, image.aeskey))
    } else {
      const voice = item.type === 3 ? item.voice_item : undefined
      const ref = item.type === 4 ? item.file_item.media : item.voice_item.media
      try {
        const original = await download(ref, fetcher, signal)
        const audio = await prepareVoice(original, signal, voice?.encode_type, voice?.sample_rate, voice?.text)
        const formats: Record<number, string> = { 1: 'pcm', 4: 'spx', 5: 'amr', 6: 'silk', 7: 'mp3', 8: 'ogg' }
        const suffix = original.subarray(0, 10).includes('#!SILK') ? 'silk' : formats[voice?.encode_type ?? 0] ?? 'bin'
        const filename = item.type === 4 ? item.file_item.file_name.split(/[\\/]/).pop()! : 'voice.' + suffix
        recordings.push({ ...audio, original, filename })
        if (!voice?.text?.trim()) transcripts.push(audio.transcript)
      } catch (error) {
        signal.throwIfAborted()
        if (!voice?.text?.trim()) throw error
        missingVoice = true
      }
    }
  }
  return { images, transcripts, recordings, missingVoice }
}
