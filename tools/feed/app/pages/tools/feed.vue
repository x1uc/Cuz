<script setup lang="ts">
useHead({ title: '时间线 - Workbench' })

type FeedAttachmentKind = 'image' | 'video' | 'audio' | 'document' | 'other'
type FeedFilter = 'all' | 'pinned' | 'insight' | 'image' | 'video' | 'audio' | 'document'

interface FeedAttachment {
  id: string
  kind: FeedAttachmentKind
  originalName: string
  mimeType: string
  sizeBytes: number
  width: number | null
  height: number | null
  durationMs: number | null
  transcript: string | null
  sortOrder: number
  url: string
  downloadUrl: string
}

interface FeedPost {
  id: string
  content: string
  userComment: string | null
  source: string
  sourceRef: string | null
  sourceUrl: string | null
  authorName: string | null
  authorHandle: string | null
  authorAvatar: string | null
  isPinned: boolean
  aiInsight: string | null
  aiInsightModel: string | null
  aiInsightAt: string | null
  metadata: Record<string, unknown> | null
  publishedAt: string
  createdAt: string
  updatedAt: string
  attachments: FeedAttachment[]
}

interface PostsResponse {
  items: FeedPost[]
  total: number
  hasMore: boolean
}

const PAGE_SIZE = 30
const USER_AVATAR = '/avatar.jpg'

const FILTER_OPTIONS: ReadonlyArray<{ key: FeedFilter; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'pinned', label: '置顶' },
  { key: 'insight', label: 'AI 见解' },
  { key: 'image', label: '图片' },
  { key: 'video', label: '视频' },
  { key: 'audio', label: '音频' },
  { key: 'document', label: '文档' }
]

const searchInput = ref('')
const activeQuery = ref('')
const activeFilter = ref<FeedFilter>('all')
const items = ref<FeedPost[]>([])
const total = ref(0)
const hasMore = ref(false)
const isLoadingMore = ref(false)
const isRefreshing = ref(false)
const archivingIds = ref<Set<string>>(new Set())
const loadError = ref<string | null>(null)

const lightboxState = ref<{ images: FeedAttachment[]; index: number } | null>(null)
const lightboxImage = computed(() => {
  if (!lightboxState.value) return null
  return lightboxState.value.images[lightboxState.value.index] ?? null
})

const openLightbox = (images: FeedAttachment[], index: number) => {
  lightboxState.value = { images, index }
}

const stepLightbox = (delta: number) => {
  if (!lightboxState.value) return
  const len = lightboxState.value.images.length
  if (len <= 1) return
  lightboxState.value = {
    images: lightboxState.value.images,
    index: (lightboxState.value.index + delta + len) % len
  }
}

const activeInsightPostId = ref<string | null>(null)
const cachedInsightPost = ref<FeedPost | null>(null)

const hasInsight = (post: FeedPost) => Boolean(post.aiInsight)

const activeInsightPost = computed(() => {
  if (!activeInsightPostId.value) return null
  return items.value.find((item) => item.id === activeInsightPostId.value && hasInsight(item)) ?? null
})

watch(activeInsightPost, (post) => {
  if (post) cachedInsightPost.value = post
})

const isInsightOpen = computed(() => Boolean(activeInsightPost.value))
const displayInsightPost = computed(() => activeInsightPost.value ?? cachedInsightPost.value)

const toggleInsight = (post: FeedPost) => {
  if (!hasInsight(post)) return
  activeInsightPostId.value = activeInsightPostId.value === post.id ? null : post.id
}

const buildQueryParams = (offset = 0) => ({
  q: activeQuery.value || undefined,
  pinned: activeFilter.value === 'pinned' ? 'true' : undefined,
  hasInsight: activeFilter.value === 'insight' ? 'true' : undefined,
  kind: activeFilter.value === 'image'
    || activeFilter.value === 'video'
    || activeFilter.value === 'audio'
    || activeFilter.value === 'document'
    ? activeFilter.value
    : undefined,
  limit: PAGE_SIZE,
  offset
})

const querySignature = () => JSON.stringify(buildQueryParams(0))

const {
  data: initialData,
  pending: isInitialLoading,
  error: fetchError,
  refresh
} = await useFetch<PostsResponse>('/api/feed/posts', {
  query: computed(() => buildQueryParams(0))
})

watch(
  initialData,
  (val) => {
    if (!val) return
    items.value = val.items
    total.value = val.total
    hasMore.value = val.hasMore
    loadError.value = null
  },
  { immediate: true }
)

watch(
  fetchError,
  (err) => {
    if (err) {
      loadError.value = '加载时间线失败，请稍后重试。'
    }
  },
  { immediate: true }
)

let searchTimer: ReturnType<typeof setTimeout> | null = null
watch(searchInput, (val) => {
  if (searchTimer) clearTimeout(searchTimer)
  searchTimer = setTimeout(() => {
    activeQuery.value = val.trim()
  }, 240)
})

const setFilter = (filter: FeedFilter) => {
  if (activeFilter.value === filter) return
  loadError.value = null
  activeFilter.value = filter
}

const resetFilters = () => {
  if (searchTimer) clearTimeout(searchTimer)
  searchInput.value = ''
  activeQuery.value = ''
  activeFilter.value = 'all'
  loadError.value = null
}

const hasActiveFilters = computed(() => Boolean(activeQuery.value) || activeFilter.value !== 'all')

const refreshFeed = async () => {
  if (isRefreshing.value) return
  isRefreshing.value = true
  loadError.value = null
  try {
    await refresh()
    if (fetchError.value) {
      loadError.value = '刷新时间线失败，请稍后重试。'
    } else if (initialData.value) {
      items.value = initialData.value.items
      total.value = initialData.value.total
      hasMore.value = initialData.value.hasMore
    }
  } catch {
    loadError.value = '刷新时间线失败，请稍后重试。'
  } finally {
    isRefreshing.value = false
  }
}

const loadMore = async () => {
  if (isLoadingMore.value || !hasMore.value) return
  isLoadingMore.value = true
  loadError.value = null
  const sig = querySignature()
  try {
    const res = await $fetch<PostsResponse>('/api/feed/posts', {
      query: buildQueryParams(items.value.length)
    })
    if (sig !== querySignature()) return
    items.value = [...items.value, ...res.items]
    total.value = res.total
    hasMore.value = res.hasMore
  } catch {
    loadError.value = '加载更多失败，请稍后重试。'
  } finally {
    isLoadingMore.value = false
  }
}

const archivePost = async (post: FeedPost) => {
  if (archivingIds.value.has(post.id)) return
  const next = new Set(archivingIds.value)
  next.add(post.id)
  archivingIds.value = next
  loadError.value = null
  try {
    await $fetch(`/api/feed/posts/${post.id}`, {
      method: 'DELETE'
    })
    items.value = items.value.filter((item) => item.id !== post.id)
    total.value = Math.max(0, total.value - 1)
    if (activeInsightPostId.value === post.id) {
      activeInsightPostId.value = null
    }
    if (cachedInsightPost.value?.id === post.id) {
      cachedInsightPost.value = null
    }
  } catch {
    loadError.value = '归档失败，请稍后重试。'
  } finally {
    const after = new Set(archivingIds.value)
    after.delete(post.id)
    archivingIds.value = after
  }
}

const formatFileSize = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

const formatTime = (iso: string): string => {
  const date = new Date(iso)
  const now = new Date()
  const diffMs = now.getTime() - date.getTime()
  const diffMin = Math.floor(diffMs / 60000)
  const diffHour = Math.floor(diffMs / 3600000)

  if (diffMin >= 0 && diffMin < 1) return '刚刚'
  if (diffMin >= 1 && diffMin < 60) return `${diffMin}m`
  if (diffHour >= 1 && diffHour < 24) return `${diffHour}h`

  if (date.getFullYear() === now.getFullYear()) {
    return `${date.getMonth() + 1}月${date.getDate()}日`
  }
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`
}

const formatExactTime = (iso: string | null): string => {
  if (!iso) return '未记录'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '未记录'
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

const defaultSourceHandle = (source: string): string => {
  const key = source.toLowerCase()
  if (key === 'telegram') return '@telegram'
  if (key === 'twitter') return '@twitter'
  if (key === 'api' || key === 'mcp') return '@assistant'
  return '@me'
}

const originalTime = (post: FeedPost) =>
  post.userComment && typeof post.metadata?.tweetedAt === 'string' ? post.metadata.tweetedAt : post.publishedAt

const authorInfo = (post: FeedPost): { name: string; handle: string; avatar: string } => {
  return {
    name: post.authorName || '我',
    handle: post.authorHandle || defaultSourceHandle(post.source),
    avatar: post.authorAvatar || USER_AVATAR
  }
}

const onAvatarError = (event: Event) => {
  const img = event.target as HTMLImageElement | null
  if (img && !img.src.endsWith(USER_AVATAR)) {
    img.src = USER_AVATAR
  }
}

const getDocBadge = (att: FeedAttachment): { label: string; tone: string } => {
  const ext = att.originalName.split('.').pop()?.toLowerCase() || ''
  if (ext === 'pdf' || att.mimeType === 'application/pdf') return { label: 'PDF', tone: 'pdf' }
  if (['doc', 'docx'].includes(ext) || att.mimeType.includes('word')) return { label: 'WORD', tone: 'word' }
  if (['xls', 'xlsx', 'csv'].includes(ext) || att.mimeType.includes('excel') || att.mimeType.includes('spreadsheet')) {
    return { label: 'XLSX', tone: 'excel' }
  }
  if (['ppt', 'pptx'].includes(ext) || att.mimeType.includes('presentation')) return { label: 'PPT', tone: 'ppt' }
  return { label: ext ? ext.slice(0, 4).toUpperCase() : 'FILE', tone: 'generic' }
}

const getImages = (post: FeedPost) => post.attachments.filter((a) => a.kind === 'image')
const getVideos = (post: FeedPost) => post.attachments.filter((a) => a.kind === 'video')
const getAudios = (post: FeedPost) => post.attachments.filter((a) => a.kind === 'audio')
const getFiles = (post: FeedPost) => post.attachments.filter((a) => a.kind === 'document' || a.kind === 'other')

const onGlobalKeydown = (event: KeyboardEvent) => {
  if (event.key === 'Escape') {
    if (lightboxState.value) lightboxState.value = null
    else if (activeInsightPostId.value) activeInsightPostId.value = null
  } else if (lightboxState.value) {
    if (event.key === 'ArrowLeft') stepLightbox(-1)
    else if (event.key === 'ArrowRight') stepLightbox(1)
  }
}

onMounted(() => {
  window.addEventListener('keydown', onGlobalKeydown)
})

onBeforeUnmount(() => {
  if (searchTimer) clearTimeout(searchTimer)
  window.removeEventListener('keydown', onGlobalKeydown)
})
</script>

<template>
  <section class="xf-workspace">
    <div class="xf-viewport">
      <div class="xf-column">
        <!-- Sticky Top Bar -->
        <header class="xf-topbar">
          <div class="xf-topbar-title">
            <h1>时间线</h1>
            <span v-if="total > 0" class="xf-topbar-count">{{ total }} 条</span>
          </div>

          <div class="xf-topbar-actions">
            <label class="xf-search">
              <svg
                viewBox="0 0 24 24"
                width="15"
                height="15"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="square"
                class="xf-search-icon"
                aria-hidden="true"
              >
                <circle cx="11" cy="11" r="7" />
                <path d="m20 20-3.5-3.5" />
              </svg>
              <input
                v-model="searchInput"
                type="search"
                class="xf-search-input"
                placeholder="搜索正文、评论或附件"
                aria-label="搜索时间线"
                @keydown.esc="searchInput = ''"
              >
              <button
                v-if="searchInput"
                type="button"
                class="xf-search-clear"
                aria-label="清空搜索"
                @click="searchInput = ''"
              >
                ×
              </button>
            </label>

            <button
              type="button"
              class="xf-refresh-btn"
              :disabled="isRefreshing || isInitialLoading"
              title="刷新时间线"
              aria-label="刷新时间线"
              @click="refreshFeed"
            >
              <svg
                viewBox="0 0 24 24"
                width="14"
                height="14"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="square"
                :class="{ 'is-spinning': isRefreshing }"
                aria-hidden="true"
              >
                <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                <path d="M21 3v6h-6" />
              </svg>
              <span>{{ isRefreshing ? '刷新中' : '刷新' }}</span>
            </button>
          </div>
        </header>

        <!-- Read-only Filter Strip -->
        <div class="xf-filter-strip" role="tablist" aria-label="时间线筛选">
          <button
            v-for="opt in FILTER_OPTIONS"
            :key="opt.key"
            type="button"
            role="tab"
            :aria-selected="activeFilter === opt.key"
            class="xf-filter-tab"
            :class="{ 'is-active': activeFilter === opt.key }"
            @click="setFilter(opt.key)"
          >
            {{ opt.label }}
          </button>
        </div>

        <p v-if="loadError" class="xf-banner-error" role="alert">{{ loadError }}</p>

        <!-- Feed Stream -->
        <div v-if="isInitialLoading && items.length === 0" class="xf-empty">
          正在加载时间线...
        </div>

        <div v-else-if="items.length === 0" class="xf-empty">
          <template v-if="hasActiveFilters">
            <p class="xf-empty-title">
              {{ activeQuery ? `没有匹配「${activeQuery}」的记录` : '当前筛选下暂无记录' }}
            </p>
            <button type="button" class="xf-outline-btn" @click="resetFilters">
              重置筛选
            </button>
          </template>
          <template v-else>
            <p class="xf-empty-title">暂无时间线记录</p>
            <p class="xf-empty-desc">
              暂无时间线记录，可通过微信或 Telegram 发送带 timeline 的消息添加
            </p>
          </template>
        </div>

        <div v-else class="xf-feed">
          <article
            v-for="post in items"
            :key="post.id"
            class="xf-post"
            :class="{ 'is-insight-open': activeInsightPostId === post.id }"
          >
            <div :class="{ 'xf-thread-line': post.userComment }">
              <div class="xf-avatar">
                <img
                  :src="authorInfo(post).avatar"
                  :alt="authorInfo(post).name"
                  class="xf-avatar-img"
                  @error="onAvatarError"
                >
              </div>
            </div>

            <div class="xf-post-body">
              <header class="xf-post-head">
                <div class="xf-post-identity">
                  <span class="xf-author-name">{{ authorInfo(post).name }}</span>
                  <span class="xf-author-handle">{{ authorInfo(post).handle }}</span>
                  <time
                    :datetime="originalTime(post)"
                    :title="`添加于 ${formatExactTime(post.publishedAt)}`"
                    class="xf-post-time"
                  >
                    {{ formatTime(originalTime(post)) }}
                  </time>
                  <span v-if="post.isPinned" class="xf-pinned-tag">置顶</span>
                </div>

                <div class="xf-post-head-right">
                  <a
                    v-if="post.sourceUrl"
                    :href="post.sourceUrl"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="xf-post-icon-btn"
                    title="打开原帖"
                    aria-label="打开原帖"
                  >
                    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="square" aria-hidden="true">
                      <path d="M14 5h5v5" />
                      <path d="M19 5 10 14" />
                      <path d="M19 14v5H5V5h5" />
                    </svg>
                  </a>

                  <button
                    v-if="hasInsight(post)"
                    type="button"
                    class="xf-post-icon-btn"
                    :class="{ 'is-active': activeInsightPostId === post.id }"
                    :aria-expanded="activeInsightPostId === post.id"
                    title="AI 见解"
                    aria-label="查看 AI 见解"
                    @click="toggleInsight(post)"
                  >
                    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="square" aria-hidden="true">
                      <path d="M12 3 14.5 9.5 21 12 14.5 14.5 12 21 9.5 14.5 3 12 9.5 9.5 12 3Z" />
                    </svg>
                  </button>

                  <button
                    type="button"
                    class="xf-post-archive-btn"
                    :disabled="archivingIds.has(post.id)"
                    title="归档"
                    aria-label="归档"
                    @click="archivePost(post)"
                  >
                    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="square" aria-hidden="true">
                      <rect x="3" y="4" width="18" height="4" />
                      <path d="M5 8v12h14V8" />
                      <path d="M9.5 13h5" />
                    </svg>
                    <span>{{ archivingIds.has(post.id) ? '归档中' : '归档' }}</span>
                  </button>
                </div>
              </header>

              <div v-if="post.content" class="xf-post-text">{{ post.content }}</div>

              <!-- Images -->
              <div
                v-if="getImages(post).length > 0"
                class="xf-media-box xf-image-grid"
                :class="{
                  'is-single': getImages(post).length === 1,
                  'is-multi': getImages(post).length >= 2
                }"
              >
                <button
                  v-for="(img, imgIdx) in getImages(post)"
                  :key="img.id"
                  type="button"
                  class="xf-image-cell"
                  @click="openLightbox(getImages(post), imgIdx)"
                >
                  <img :src="img.url" :alt="img.originalName" loading="lazy" class="xf-image-el">
                </button>
              </div>

              <!-- Videos -->
              <div v-if="getVideos(post).length > 0" class="xf-media-stack">
                <div v-for="vid in getVideos(post)" :key="vid.id" class="xf-media-box xf-video-box">
                  <video
                    :src="vid.url"
                    controls
                    playsinline
                    preload="metadata"
                    class="xf-video-el"
                  />
                </div>
              </div>

              <!-- Audio -->
              <div v-if="getAudios(post).length > 0" class="xf-media-stack">
                <div v-for="aud in getAudios(post)" :key="aud.id" class="xf-media-box xf-audio-box">
                  <div class="xf-audio-meta">
                    <span class="xf-audio-name">{{ aud.originalName }}</span>
                    <div class="xf-audio-meta-right">
                      <a :href="aud.downloadUrl" download class="xf-audio-download" @click.stop>下载原音</a>
                      <span class="xf-audio-size">{{ formatFileSize(aud.sizeBytes) }}</span>
                    </div>
                  </div>
                  <audio :src="aud.url" controls preload="metadata" class="xf-audio-el" />
                  <p v-if="aud.transcript" class="xf-transcript">{{ aud.transcript }}</p>
                </div>
              </div>

              <!-- Document & Generic File Attachments -->
              <div v-if="getFiles(post).length > 0" class="xf-media-stack">
                <div v-for="doc in getFiles(post)" :key="doc.id" class="xf-media-box xf-file-box">
                  <span class="xf-file-badge" :class="`tone-${getDocBadge(doc).tone}`">
                    {{ getDocBadge(doc).label }}
                  </span>

                  <div class="xf-file-meta">
                    <span class="xf-file-name">{{ doc.originalName }}</span>
                    <span class="xf-file-size">{{ formatFileSize(doc.sizeBytes) }}</span>
                  </div>

                  <div class="xf-file-actions">
                    <a
                      v-if="doc.mimeType === 'application/pdf'"
                      :href="doc.url"
                      target="_blank"
                      rel="noopener noreferrer"
                      class="xf-file-btn"
                    >
                      预览
                    </a>
                    <a :href="doc.downloadUrl" class="xf-file-btn is-accent">
                      下载
                    </a>
                  </div>
                </div>
              </div>
            </div>

            <template v-if="post.userComment">
              <div class="xf-avatar">
                <img :src="USER_AVATAR" alt="我的头像" class="xf-avatar-img">
              </div>
              <div class="xf-post-body xf-reply">
                <div class="xf-post-identity">
                  <span class="xf-author-name">我</span>
                  <span class="xf-author-handle">@me</span>
                </div>
                <div class="xf-post-text">{{ post.userComment }}</div>
              </div>
            </template>
          </article>

          <div v-if="hasMore" class="xf-load-more">
            <button
              type="button"
              class="xf-outline-btn"
              :disabled="isLoadingMore"
              @click="loadMore"
            >
              {{ isLoadingMore ? '加载中...' : `加载更多（${items.length} / ${total}）` }}
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- Right-side Expandable Read-Only AI Insight Panel -->
    <div
      class="xf-insight-shell"
      :class="{ 'is-open': isInsightOpen }"
      :aria-hidden="!isInsightOpen"
    >
      <aside class="xf-insight-pane" aria-label="AI 见解">
        <header class="xf-insight-header">
          <div class="xf-insight-title-row">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" aria-hidden="true">
              <path d="M12 3 14.5 9.5 21 12 14.5 14.5 12 21 9.5 14.5 3 12 9.5 9.5 12 3Z" />
            </svg>
            <h2>AI 见解</h2>
          </div>
          <button
            type="button"
            class="xf-insight-close"
            :tabindex="isInsightOpen ? 0 : -1"
            aria-label="关闭 AI 见解"
            @click="activeInsightPostId = null"
          >
            ×
          </button>
        </header>

        <div v-if="displayInsightPost" class="xf-insight-scroll">
          <dl class="xf-insight-meta">
            <div v-if="displayInsightPost.aiInsight" class="xf-insight-meta-row">
              <dt>模型</dt>
              <dd class="xf-mono">{{ displayInsightPost.aiInsightModel || '未指定模型' }}</dd>
            </div>
            <div v-if="displayInsightPost.aiInsight" class="xf-insight-meta-row">
              <dt>时间</dt>
              <dd class="xf-mono">{{ formatExactTime(displayInsightPost.aiInsightAt || displayInsightPost.publishedAt) }}</dd>
            </div>
            <div v-if="displayInsightPost.sourceUrl" class="xf-insight-meta-row">
              <dt>原帖</dt>
              <dd>
                <a
                  :href="displayInsightPost.sourceUrl"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="xf-insight-link"
                >
                  打开原链接
                </a>
              </dd>
            </div>
          </dl>

          <div v-if="displayInsightPost.content" class="xf-insight-context">
            <p>{{ displayInsightPost.content }}</p>
          </div>

          <div v-if="displayInsightPost.userComment" class="xf-insight-comment">
            <strong>我的留言</strong>
            <p>{{ displayInsightPost.userComment }}</p>
          </div>
          <div class="xf-insight-body">
            {{ displayInsightPost.aiInsight || '暂无 AI 见解' }}
          </div>
        </div>
      </aside>
    </div>

    <!-- Sharp Lightbox -->
    <Teleport to="body">
      <div
        v-if="lightboxImage && lightboxState"
        class="xf-lightbox"
        role="dialog"
        aria-modal="true"
        :aria-label="lightboxImage.originalName"
        @click.self="lightboxState = null"
      >
        <template v-if="lightboxState.images.length > 1">
          <button
            v-for="direction in [-1, 1]"
            :key="direction"
            type="button"
            class="xf-lightbox-arrow"
            :class="direction < 0 ? 'is-prev' : 'is-next'"
            :aria-label="direction < 0 ? '上一张' : '下一张'"
            @click="stepLightbox(direction)"
          >
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true">
              <path :d="direction < 0 ? 'M15 5l-7 7 7 7' : 'M9 5l7 7-7 7'" />
            </svg>
          </button>
        </template>
        <div class="xf-lightbox-frame">
          <img :src="lightboxImage.url" :alt="lightboxImage.originalName" class="xf-lightbox-img">
          <div class="xf-lightbox-bar">
            <span class="xf-lightbox-name" aria-live="polite">
              <template v-if="lightboxState.images.length > 1">
                {{ lightboxState.index + 1 }} / {{ lightboxState.images.length }} ·
              </template>
              {{ lightboxImage.originalName }}
            </span>
            <div class="xf-lightbox-actions">
              <a :href="lightboxImage.downloadUrl" class="xf-lightbox-btn">下载原图</a>
              <button type="button" class="xf-lightbox-btn" @click="lightboxState = null">关闭</button>
            </div>
          </div>
        </div>
      </div>
    </Teleport>
  </section>
</template>

<style scoped>
.xf-workspace {
  flex: 1;
  min-height: 0;
  width: 100%;
  background: var(--wb-surface);
  display: flex;
  justify-content: center;
  overflow: hidden;
  position: relative;
}

.xf-viewport {
  width: 100%;
  max-width: 760px;
  height: 100%;
  overflow-y: auto;
  overflow-x: hidden;
  background: var(--wb-surface);
  border-left: 1px solid var(--wb-border);
  border-right: 1px solid var(--wb-border);
}

.xf-column {
  width: 100%;
  min-height: 100%;
  display: flex;
  flex-direction: column;
}

.xf-topbar {
  position: sticky;
  top: 0;
  z-index: 10;
  height: 54px;
  padding: 0 18px;
  border-bottom: 1px solid var(--wb-border);
  background: var(--wb-surface);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.xf-topbar-title {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-shrink: 0;
}

.xf-topbar-title h1 {
  margin: 0;
  font-size: 17px;
  font-weight: 700;
  letter-spacing: -0.01em;
}

.xf-topbar-count {
  font-family: var(--wb-font-mono);
  font-size: 12px;
  color: var(--wb-muted);
}

.xf-topbar-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.xf-search {
  position: relative;
  display: flex;
  align-items: center;
}

.xf-search-icon {
  position: absolute;
  left: 10px;
  color: var(--wb-muted);
  pointer-events: none;
}

.xf-search-input {
  width: 220px;
  height: 32px;
  padding: 0 26px 0 32px;
  border: 1px solid var(--wb-border);
  border-radius: 0;
  background: var(--wb-surface-subtle);
  font-size: 13px;
  outline: none;
  transition: border-color 120ms ease, width 150ms ease, background-color 120ms ease;
}

.xf-search-input::-webkit-search-cancel-button {
  -webkit-appearance: none;
}

.xf-search-input:focus {
  width: 260px;
  border-color: var(--wb-accent);
  background: var(--wb-surface);
}

.xf-search-clear {
  position: absolute;
  right: 4px;
  width: 22px;
  height: 22px;
  padding: 0;
  border: none;
  border-radius: 0;
  background: transparent;
  color: var(--wb-muted);
  font-size: 15px;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.xf-search-clear:hover {
  color: var(--wb-ink);
}

.xf-refresh-btn {
  height: 32px;
  padding: 0 11px;
  border: 1px solid var(--wb-border);
  border-radius: 0;
  background: var(--wb-surface);
  color: var(--wb-ink);
  font-size: 12.5px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  transition: border-color 120ms ease, background-color 120ms ease;
}

.xf-refresh-btn:hover:not(:disabled) {
  border-color: var(--wb-border-strong);
  background: var(--wb-hover);
}

.xf-refresh-btn:disabled {
  opacity: 0.55;
  cursor: default;
}

.xf-refresh-btn svg.is-spinning {
  animation: xf-spin 700ms linear infinite;
}

@keyframes xf-spin {
  to {
    transform: rotate(360deg);
  }
}

.xf-filter-strip {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 18px;
  border-bottom: 1px solid var(--wb-border);
  background: var(--wb-surface-subtle);
  overflow-x: auto;
  scrollbar-width: none;
}

.xf-filter-tab {
  flex-shrink: 0;
  height: 26px;
  padding: 0 10px;
  border: 1px solid var(--wb-border);
  border-radius: 0;
  background: var(--wb-surface);
  color: var(--wb-muted);
  font-size: 12.5px;
  font-weight: 500;
  transition: border-color 120ms ease, color 120ms ease, background-color 120ms ease;
}

.xf-filter-tab:hover {
  color: var(--wb-ink);
  border-color: var(--wb-border-strong);
}

.xf-filter-tab.is-active {
  background: var(--wb-pill-active-bg);
  color: var(--wb-pill-active-fg);
  border-color: var(--wb-pill-active-bg);
  font-weight: 600;
}

.xf-avatar {
  width: 40px;
  height: 40px;
  flex-shrink: 0;
  border-radius: 0;
  border: 1px solid var(--wb-border);
  background: var(--wb-surface-subtle);
  overflow: hidden;
  user-select: none;
}

.xf-avatar-img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: center 25%;
}

.xf-banner-error {
  margin: 0;
  padding: 10px 18px;
  border-bottom: 1px solid var(--wb-border);
  font-size: 13px;
  color: var(--wb-danger);
}

.xf-empty {
  padding: 56px 24px;
  text-align: center;
  color: var(--wb-muted);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}

.xf-empty-title {
  margin: 0;
  font-size: 16px;
  font-weight: 650;
  color: var(--wb-ink);
}

.xf-empty-desc {
  margin: 0;
  max-width: 48ch;
  font-size: 13.5px;
  line-height: 1.65;
}

.xf-feed {
  display: flex;
  flex-direction: column;
}

.xf-post {
  display: grid;
  grid-template-columns: 40px minmax(0, 1fr);
  gap: 20px 14px;
  padding: 16px 18px 18px;
  border-bottom: 1px solid var(--wb-border);
  transition: background-color 100ms ease, box-shadow 160ms ease;
}

.xf-post:hover {
  background: var(--wb-hover);
}

.xf-post.is-insight-open {
  box-shadow: inset 2px 0 0 var(--wb-accent);
  background: var(--wb-hover);
}

.xf-post-body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.xf-post-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.xf-post-identity {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}

.xf-author-name {
  font-size: 15px;
  font-weight: 700;
  color: var(--wb-ink);
}

.xf-author-handle,
.xf-post-time {
  font-size: 13.5px;
  color: var(--wb-muted);
}

.xf-pinned-tag {
  font-size: 11.5px;
  font-weight: 600;
  padding: 1px 6px;
  border: 1px solid var(--wb-accent);
  color: var(--wb-accent);
}

.xf-post-head-right {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.xf-post-icon-btn {
  width: 28px;
  height: 28px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 0;
  background: transparent;
  color: var(--wb-muted);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: color 120ms ease, border-color 120ms ease, background-color 120ms ease;
}

.xf-post-icon-btn:hover {
  color: var(--wb-ink);
  border-color: var(--wb-border);
  background: var(--wb-surface);
}

.xf-post-icon-btn.is-active {
  color: var(--wb-accent);
  border-color: var(--wb-accent);
  background: var(--wb-accent-soft);
}

.xf-post-archive-btn {
  height: 28px;
  padding: 0 9px;
  border: 1px solid var(--wb-border);
  border-radius: 0;
  background: transparent;
  color: var(--wb-muted);
  font-size: 12px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  transition: color 120ms ease, border-color 120ms ease, background-color 120ms ease;
}

.xf-post-archive-btn:hover:not(:disabled) {
  color: var(--wb-ink);
  border-color: var(--wb-border-strong);
  background: var(--wb-surface);
}

.xf-post-archive-btn:disabled {
  opacity: 0.55;
  cursor: default;
}

.xf-thread-line {
  display: flex;
  flex-direction: column;
  align-items: center;
}

.xf-thread-line::after {
  content: '';
  width: 2px;
  flex: 1;
  margin: 5px 0 -15px;
  background: var(--wb-border-strong);
}

.xf-reply {
  gap: 4px;
}

.xf-post-text {
  font-size: 15px;
  line-height: 1.62;
  color: var(--wb-ink);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.xf-media-stack {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.xf-media-box {
  border: 1px solid var(--wb-border);
  border-radius: 0;
  background: var(--wb-surface-subtle);
  overflow: hidden;
}

.xf-image-grid {
  display: grid;
  gap: 1px;
  background: var(--wb-border);
}

.xf-image-grid.is-single {
  grid-template-columns: 1fr;
}

.xf-image-grid.is-multi {
  container-type: inline-size;
  grid-auto-flow: column;
  grid-auto-columns: minmax(min(43%, 160px), 1fr);
  overflow-x: auto;
  overscroll-behavior-x: contain;
  scroll-snap-type: x proximity;
  scrollbar-width: thin;
}

.xf-image-grid.is-multi .xf-image-cell {
  min-width: 0;
  height: clamp(150px, 39cqi, 260px);
  scroll-snap-align: start;
  cursor: zoom-in;
}

.xf-image-cell:focus-visible {
  outline: 2px solid var(--wb-accent);
  outline-offset: -3px;
}

.xf-image-cell {
  border: none;
  padding: 0;
  background: var(--wb-surface-subtle);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: zoom-in;
}

.xf-image-el {
  display: block;
  width: 100%;
  height: auto;
  object-fit: contain;
}

.xf-image-grid.is-single .xf-image-el {
  max-height: 680px;
}

.xf-image-grid.is-multi .xf-image-el {
  height: 100%;
  object-fit: cover;
}

.xf-video-box {
  background: #000000;
}

.xf-video-el {
  display: block;
  width: 100%;
  max-height: 520px;
  background: #000000;
}

.xf-audio-box {
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.xf-audio-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: 13px;
}

.xf-audio-meta-right {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
}

.xf-audio-name {
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.xf-audio-download {
  color: var(--wb-accent);
  text-decoration: none;
  font-weight: 600;
}

.xf-audio-download:hover {
  text-decoration: underline;
}

.xf-audio-size {
  color: var(--wb-muted);
  flex-shrink: 0;
}

.xf-audio-el {
  width: 100%;
  height: 36px;
}

.xf-transcript {
  margin: 2px 0 0;
  padding-top: 8px;
  border-top: 1px solid var(--wb-border);
  font-size: 13px;
  line-height: 1.6;
  color: var(--wb-muted);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.xf-file-box {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 12px;
}

.xf-file-badge {
  flex-shrink: 0;
  width: 48px;
  height: 34px;
  border-radius: 0;
  font-family: var(--wb-font-mono);
  font-size: 11px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid transparent;
}

.xf-file-badge.tone-pdf {
  background: rgba(244, 33, 46, 0.12);
  border-color: rgba(244, 33, 46, 0.35);
  color: var(--wb-danger);
}

.xf-file-badge.tone-word {
  background: var(--wb-accent-soft);
  border-color: rgba(29, 155, 240, 0.4);
  color: var(--wb-accent);
}

.xf-file-badge.tone-excel {
  background: var(--wb-timer-soft);
  border-color: rgba(56, 178, 142, 0.4);
  color: var(--wb-timer-accent);
}

.xf-file-badge.tone-ppt {
  background: rgba(199, 125, 26, 0.14);
  border-color: rgba(199, 125, 26, 0.4);
  color: #D48A25;
}

.xf-file-badge.tone-generic {
  background: var(--wb-surface);
  border-color: var(--wb-border);
  color: var(--wb-muted);
}

.xf-file-meta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.xf-file-name {
  font-size: 13.5px;
  font-weight: 500;
  color: var(--wb-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.xf-file-size {
  font-size: 12px;
  color: var(--wb-muted);
}

.xf-file-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.xf-file-btn {
  text-decoration: none;
  font-size: 12.5px;
  font-weight: 600;
  padding: 5px 10px;
  border-radius: 0;
  border: 1px solid var(--wb-border);
  background: var(--wb-surface);
  color: var(--wb-ink);
}

.xf-file-btn:hover {
  border-color: var(--wb-border-strong);
}

.xf-file-btn.is-accent {
  color: var(--wb-accent);
}

.xf-load-more {
  padding: 20px;
  display: flex;
  justify-content: center;
}

.xf-outline-btn {
  border: 1px solid var(--wb-border-strong);
  border-radius: 0;
  background: var(--wb-surface);
  color: var(--wb-ink);
  height: 34px;
  padding: 0 18px;
  font-size: 13px;
  font-weight: 600;
}

.xf-outline-btn:hover:not(:disabled) {
  background: var(--wb-hover);
}

.xf-outline-btn:disabled {
  opacity: 0.55;
  cursor: default;
}

/* Right-side Expandable AI Insight Panel */
.xf-insight-shell {
  width: 0;
  flex-shrink: 0;
  height: 100%;
  overflow: hidden;
  border-right: 0 solid var(--wb-border);
  pointer-events: none;
  transition: width 260ms cubic-bezier(0.22, 1, 0.36, 1),
    border-right-width 260ms cubic-bezier(0.22, 1, 0.36, 1);
}

.xf-insight-shell.is-open {
  width: 380px;
  border-right-width: 1px;
  pointer-events: auto;
}

.xf-insight-pane {
  width: 380px;
  height: 100%;
  background: var(--wb-surface);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  opacity: 0;
  transform: translateX(14px);
  transition: opacity 200ms ease,
    transform 260ms cubic-bezier(0.22, 1, 0.36, 1);
}

.xf-insight-shell.is-open .xf-insight-pane {
  opacity: 1;
  transform: translateX(0);
}

.xf-insight-header {
  height: 54px;
  flex-shrink: 0;
  padding: 0 18px;
  border-bottom: 1px solid var(--wb-border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.xf-insight-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--wb-accent);
}

.xf-insight-title-row h2 {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  color: var(--wb-ink);
}

.xf-insight-close {
  width: 28px;
  height: 28px;
  border: 1px solid var(--wb-border);
  border-radius: 0;
  background: transparent;
  color: var(--wb-muted);
  font-size: 18px;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.xf-insight-close:hover {
  color: var(--wb-ink);
  border-color: var(--wb-border-strong);
}

.xf-insight-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 18px;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.xf-insight-meta {
  margin: 0;
  border: 1px solid var(--wb-border);
  background: var(--wb-surface-subtle);
  display: flex;
  flex-direction: column;
}

.xf-insight-meta-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 9px 12px;
  font-size: 12.5px;
}

.xf-insight-meta-row + .xf-insight-meta-row {
  border-top: 1px solid var(--wb-border);
}

.xf-insight-meta-row dt {
  color: var(--wb-muted);
  flex-shrink: 0;
}

.xf-insight-meta-row dd {
  margin: 0;
  color: var(--wb-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.xf-mono {
  font-family: var(--wb-font-mono);
  font-size: 12px;
}

.xf-insight-link {
  color: var(--wb-accent);
  text-decoration: none;
  font-weight: 500;
}

.xf-insight-link:hover {
  text-decoration: underline;
}

.xf-insight-context {
  padding: 10px 12px;
  border-left: 2px solid var(--wb-border-strong);
  background: var(--wb-surface-subtle);
}

.xf-insight-context p {
  margin: 0;
  font-size: 13px;
  line-height: 1.55;
  color: var(--wb-muted);
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.xf-insight-comment {
  padding-bottom: 16px;
  border-bottom: 1px solid var(--wb-border);
}

.xf-insight-comment strong {
  font-size: 13px;
  color: var(--wb-muted);
}

.xf-insight-comment p {
  margin: 6px 0 0;
  line-height: 1.6;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.xf-insight-body {
  font-size: 15px;
  line-height: 1.75;
  color: var(--wb-ink);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.xf-lightbox {
  position: fixed;
  inset: 0;
  z-index: 100;
  background: rgba(0, 0, 0, 0.9);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}

.xf-lightbox-arrow {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  z-index: 1;
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  padding: 0;
  border: 1px solid rgb(255 255 255 / 25%);
  border-radius: 0;
  background: rgb(0 0 0 / 60%);
  color: white;
  cursor: pointer;
}

.xf-lightbox-arrow.is-prev { left: clamp(6px, 2vw, 32px); }
.xf-lightbox-arrow.is-next { right: clamp(6px, 2vw, 32px); }
.xf-lightbox-arrow:hover { background: rgb(0 0 0 / 90%); }
.xf-lightbox-arrow:focus-visible { outline: 2px solid white; }

.xf-lightbox-frame {
  max-width: 92vw;
  max-height: 92vh;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.xf-lightbox-img {
  max-width: 92vw;
  max-height: calc(92vh - 48px);
  border: 1px solid #2F3336;
  border-radius: 0;
  object-fit: contain;
}

.xf-lightbox-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  color: #E7E9EA;
  font-size: 13px;
}

.xf-lightbox-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.xf-lightbox-actions {
  display: flex;
  gap: 8px;
  flex-shrink: 0;
}

.xf-lightbox-btn {
  border: 1px solid #464B50;
  border-radius: 0;
  background: #000000;
  color: #E7E9EA;
  text-decoration: none;
  padding: 5px 12px;
  font-size: 12.5px;
}

@media (max-width: 1180px) {
  .xf-insight-shell {
    position: absolute;
    top: 0;
    right: 0;
    z-index: 30;
    width: min(380px, 100%);
    border-right: none;
    border-left: 1px solid var(--wb-border-strong);
    transform: translateX(100%);
    transition: transform 240ms cubic-bezier(0.22, 1, 0.36, 1);
  }

  .xf-insight-shell.is-open {
    width: min(380px, 100%);
    border-right-width: 0;
    transform: translateX(0);
  }

  .xf-insight-pane {
    width: 100%;
    transform: none;
  }
}

@media (max-width: 780px) {
  .xf-viewport {
    border-left: none;
    border-right: none;
  }

  .xf-topbar-actions {
    flex: 1;
    justify-content: flex-end;
  }

  .xf-search {
    min-width: 0;
    flex: 1;
    max-width: 170px;
  }

  .xf-search-input,
  .xf-search-input:focus {
    width: 100%;
  }
}
</style>
