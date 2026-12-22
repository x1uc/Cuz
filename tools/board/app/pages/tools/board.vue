<script setup lang="ts">
useHead({ title: '任务看板 - Workbench' })

type BoardStatus = 'todo' | 'done'
type BoardPriority = 'xhigh' | 'high' | 'medium' | 'low'
type ViewTab = 'todo' | 'done' | 'archived'
type PriorityFilter = 'all' | BoardPriority

interface BoardAttachment {
  id: string
  itemId: string
  originalName: string
  mimeType: string
  sizeBytes: number
  sortOrder: number
  url: string
  createdAt: string
}

interface BoardItem {
  id: string
  title: string
  project: string | null
  notes: string | null
  status: BoardStatus
  priority: BoardPriority
  isArchived: boolean
  sortOrder: number
  completedAt: string | null
  createdAt: string
  updatedAt: string
  attachments: BoardAttachment[]
}

interface BoardListResponse {
  items: BoardItem[]
  counts: {
    todo: number
    done: number
    archived: number
  }
  projects?: string[]
}

interface PriorityOption {
  value: BoardPriority
  label: string
}

const PRIORITIES: PriorityOption[] = [
  { value: 'xhigh', label: '极高' },
  { value: 'high', label: '高' },
  { value: 'medium', label: '中' },
  { value: 'low', label: '低' }
]

const PRIORITY_LABEL: Record<BoardPriority, string> = {
  xhigh: '极高',
  high: '高',
  medium: '中',
  low: '低'
}

const PRIORITY_RANK: Record<BoardPriority, number> = {
  xhigh: 0,
  high: 1,
  medium: 2,
  low: 3
}

const PROJECT_TONE_COUNT = 16

const hashProjectName = (name: string): number => {
  let h = 2166136261
  for (let i = 0; i < name.length; i += 1) {
    h ^= name.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

const isValidPriority = (val: unknown): val is BoardPriority =>
  val === 'xhigh' || val === 'high' || val === 'medium' || val === 'low'

const normalizeItem = (item: BoardItem): BoardItem => ({
  ...item,
  project: typeof item.project === 'string' && item.project.trim() ? item.project.trim() : null,
  status: item.status === 'done' ? 'done' : 'todo',
  priority: isValidPriority(item.priority) ? item.priority : 'medium',
  isArchived: Boolean(item.isArchived),
  sortOrder: typeof item.sortOrder === 'number' ? item.sortOrder : 0,
  attachments: Array.isArray(item.attachments) ? item.attachments : []
})

const sortTabItems = (list: BoardItem[], tab: ViewTab): BoardItem[] => {
  return [...list].sort((a, b) => {
    if (tab === 'todo') {
      const orderDiff = (a.sortOrder ?? 0) - (b.sortOrder ?? 0)
      if (orderDiff !== 0) return orderDiff
      const rankDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]
      if (rankDiff !== 0) return rankDiff
      return Date.parse(a.createdAt) - Date.parse(b.createdAt)
    }
    if (tab === 'done') {
      return Date.parse(b.completedAt || b.updatedAt) - Date.parse(a.completedAt || a.updatedAt)
    }
    return Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
  })
}

const {
  data: boardData,
  pending: isLoading,
  error: fetchError,
  refresh: refreshBoard
} = await useFetch<BoardListResponse>('/api/board/items', {
  query: { includeArchived: 'true' }
})

const items = ref<BoardItem[]>([])

const projectToneMap = computed<Map<string, number>>(() => {
  const earliestByProject = new Map<string, number>()
  for (const item of items.value) {
    const name = item.project?.trim()
    if (!name) continue
    const ts = Date.parse(item.createdAt) || 0
    const prev = earliestByProject.get(name)
    if (prev === undefined || ts < prev) {
      earliestByProject.set(name, ts)
    }
  }

  const ordered = Array.from(earliestByProject.entries())
    .sort((a, b) => (a[1] !== b[1] ? a[1] - b[1] : a[0].localeCompare(b[0])))
    .map(([name]) => name)

  const used = new Set<number>()
  const map = new Map<string, number>()
  for (const name of ordered) {
    let slot = hashProjectName(name) % PROJECT_TONE_COUNT
    if (used.size < PROJECT_TONE_COUNT) {
      while (used.has(slot)) {
        slot = (slot + 5) % PROJECT_TONE_COUNT
      }
      used.add(slot)
    }
    map.set(name, slot)
  }
  return map
})

const projectTone = (name: string): number => {
  const trimmed = name.trim()
  return projectToneMap.value.get(trimmed) ?? (hashProjectName(trimmed) % PROJECT_TONE_COUNT)
}
const errorMsg = ref<string | null>(null)
const isRefreshing = ref(false)
const activeTab = ref<ViewTab>('todo')
const activePriorityFilter = ref<PriorityFilter>('all')
const searchQuery = ref('')
const mutatingIds = ref<Set<string>>(new Set())

// Right detail panel & secondary inspector edit state
const detailItemId = ref<string | null>(null)
const detailItem = computed<BoardItem | null>(() => {
  if (!detailItemId.value) return null
  return items.value.find((item) => item.id === detailItemId.value) ?? null
})
const draftTitle = ref('')
const draftProject = ref('')
const draftNotes = ref('')
const draftPriority = ref<BoardPriority>('medium')
const detailEditError = ref<string | null>(null)
let saveTimer: ReturnType<typeof setTimeout> | null = null
let draftRevision = 0

const clearSaveTimer = () => {
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
}

const knownProjects = computed<string[]>(() => {
  const seen = new Set<string>()
  const result: string[] = []
  for (const name of boardData.value?.projects ?? []) {
    const trimmed = name.trim()
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed)
      result.push(trimmed)
    }
  }
  for (const item of items.value) {
    const trimmed = item.project?.trim()
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed)
      result.push(trimmed)
    }
  }
  return result
})

const syncDraftFromItem = (item: BoardItem | null) => {
  clearSaveTimer()
  draftRevision += 1
  if (!item) {
    draftTitle.value = ''
    draftProject.value = ''
    draftNotes.value = ''
    draftPriority.value = 'medium'
    detailEditError.value = null
    return
  }
  draftTitle.value = item.title
  draftProject.value = item.project ?? ''
  draftNotes.value = item.notes ?? ''
  draftPriority.value = item.priority
  detailEditError.value = null
}

watch(
  detailItemId,
  () => {
    syncDraftFromItem(detailItem.value)
  },
  { immediate: true }
)

// Lightbox state
const lightboxState = ref<{ images: BoardAttachment[]; index: number } | null>(null)
const lightboxImage = computed(() => {
  if (!lightboxState.value) return null
  return lightboxState.value.images[lightboxState.value.index] ?? null
})

watch(
  boardData,
  (val) => {
    if (!val?.items) return
    items.value = val.items.map(normalizeItem)
  },
  { immediate: true }
)

watch(
  fetchError,
  (err) => {
    errorMsg.value = err ? '加载看板任务失败，请稍后重试' : null
  },
  { immediate: true }
)

const tabCounts = computed<Record<ViewTab, number>>(() => {
  let todo = 0
  let done = 0
  let archived = 0
  for (const item of items.value) {
    if (item.isArchived) {
      archived += 1
    } else if (item.status === 'done') {
      done += 1
    } else {
      todo += 1
    }
  }
  return { todo, done, archived }
})

const currentTabItems = computed<BoardItem[]>(() => {
  const list = items.value.filter((item) => {
    if (activeTab.value === 'archived') return item.isArchived
    if (item.isArchived) return false
    return item.status === activeTab.value
  })
  return sortTabItems(list, activeTab.value)
})

const priorityCounts = computed<Record<BoardPriority, number>>(() => {
  const counts: Record<BoardPriority, number> = {
    xhigh: 0,
    high: 0,
    medium: 0,
    low: 0
  }
  for (const item of currentTabItems.value) {
    counts[item.priority] += 1
  }
  return counts
})

const normalizedQuery = computed(() => searchQuery.value.trim().toLowerCase())

const filteredItems = computed<BoardItem[]>(() => {
  const q = normalizedQuery.value
  const pf = activePriorityFilter.value
  return currentTabItems.value.filter((item) => {
    if (pf !== 'all' && item.priority !== pf) return false
    if (q) {
      const inTitle = item.title.toLowerCase().includes(q)
      const inProject = (item.project ?? '').toLowerCase().includes(q)
      const inNotes = (item.notes ?? '').toLowerCase().includes(q)
      if (!inTitle && !inProject && !inNotes) return false
    }
    return true
  })
})

const extractErrorMessage = (err: unknown, fallback: string): string => {
  const data = (err as { data?: { statusMessage?: string; message?: string } })?.data
  return data?.statusMessage || data?.message || fallback
}

const handleRefresh = async () => {
  if (isRefreshing.value) return
  isRefreshing.value = true
  errorMsg.value = null
  try {
    await refreshBoard()
  } catch (err) {
    errorMsg.value = extractErrorMessage(err, '刷新失败，请稍后重试')
  } finally {
    isRefreshing.value = false
  }
}

const patchItem = async (
  item: BoardItem,
  patch: { status?: BoardStatus; isArchived?: boolean },
  fallbackError: string
) => {
  if (mutatingIds.value.has(item.id)) return

  errorMsg.value = null
  const nextSet = new Set(mutatingIds.value)
  nextSet.add(item.id)
  mutatingIds.value = nextSet

  const snapshot = items.value.map((cur) => ({ ...cur, attachments: [...cur.attachments] }))
  const nowIso = new Date().toISOString()
  const nextStatus = patch.status ?? item.status
  const nextArchived = patch.isArchived ?? item.isArchived
  const optimistic: BoardItem = {
    ...item,
    status: nextStatus,
    isArchived: nextArchived,
    completedAt:
      patch.status !== undefined
        ? nextStatus === 'done'
          ? nowIso
          : null
        : item.completedAt,
    updatedAt: nowIso
  }

  items.value = items.value.map((cur) => (cur.id === item.id ? optimistic : cur))

  try {
    const res = await $fetch<{ item: BoardItem }>(`/api/board/items/${item.id}`, {
      method: 'PATCH',
      body: patch
    })
    const updated = normalizeItem(res.item)
    items.value = items.value.map((cur) => (cur.id === updated.id ? updated : cur))
  } catch (err) {
    items.value = snapshot
    errorMsg.value = extractErrorMessage(err, fallbackError)
  } finally {
    const doneSet = new Set(mutatingIds.value)
    doneSet.delete(item.id)
    mutatingIds.value = doneSet
  }
}

const completeItem = (item: BoardItem) =>
  patchItem(item, { status: 'done' }, '标记完成失败')

const reopenItem = (item: BoardItem) =>
  patchItem(item, { status: 'todo' }, '重新打开任务失败')

const archiveItem = (item: BoardItem) =>
  patchItem(item, { isArchived: true }, '归档任务失败')

const unarchiveItem = (item: BoardItem) =>
  patchItem(item, { isArchived: false }, '取消归档失败')

// Custom drag-and-drop & Alt+Arrow reordering (active todo tab without search query)
const canReorder = computed<boolean>(
  () => activeTab.value === 'todo' && !normalizedQuery.value && filteredItems.value.length > 1
)
const draggingId = ref<string | null>(null)
const dropTarget = ref<{ id: string; position: 'before' | 'after' } | null>(null)
const isReordering = ref(false)

const commitVisibleReorder = async (nextVisibleOrder: BoardItem[]) => {
  const fullList = [...currentTabItems.value]
  const visibleIds = new Set(nextVisibleOrder.map((item) => item.id))
  const slots: number[] = []
  for (let i = 0; i < fullList.length; i += 1) {
    if (visibleIds.has(fullList[i]!.id)) slots.push(i)
  }
  for (let idx = 0; idx < slots.length; idx += 1) {
    fullList[slots[idx]!] = nextVisibleOrder[idx]!
  }

  const orderedIds = fullList.map((item) => item.id)
  if (orderedIds.length === 0) return

  const orderMap = new Map<string, number>()
  orderedIds.forEach((id, index) => orderMap.set(id, index + 1))

  const snapshot = items.value.map((cur) => ({ ...cur, attachments: [...cur.attachments] }))
  errorMsg.value = null
  isReordering.value = true

  items.value = items.value.map((cur) => {
    const nextOrder = orderMap.get(cur.id)
    return nextOrder !== undefined ? { ...cur, sortOrder: nextOrder } : cur
  })

  try {
    const res = await $fetch<{ items: BoardItem[] }>('/api/board/items/reorder', {
      method: 'POST',
      body: { orderedIds }
    })
    const serverById = new Map(res.items.map((item) => [item.id, normalizeItem(item)]))
    items.value = items.value.map((cur) => serverById.get(cur.id) ?? cur)
  } catch (err) {
    items.value = snapshot
    errorMsg.value = extractErrorMessage(err, '调整任务排序失败')
  } finally {
    isReordering.value = false
  }
}

const onRowDragStart = (item: BoardItem, event: DragEvent) => {
  if (!canReorder.value || isReordering.value) {
    event.preventDefault()
    return
  }
  const targetEl = event.target as HTMLElement | null
  if (targetEl?.closest('button, input, textarea, a')) {
    event.preventDefault()
    return
  }
  draggingId.value = item.id
  dropTarget.value = null
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', item.id)
  }
}

const onRowDragOver = (item: BoardItem, event: DragEvent) => {
  if (!canReorder.value || !draggingId.value || draggingId.value === item.id) return
  const el = event.currentTarget as HTMLElement | null
  if (!el) return
  const rect = el.getBoundingClientRect()
  const position = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
  dropTarget.value = { id: item.id, position }
}

const onRowDragLeave = (item: BoardItem, event: DragEvent) => {
  const el = event.currentTarget as HTMLElement | null
  const related = event.relatedTarget as Node | null
  if (el && related && el.contains(related)) return
  if (dropTarget.value?.id === item.id) {
    dropTarget.value = null
  }
}

const onRowDragEnd = () => {
  draggingId.value = null
  dropTarget.value = null
}

const onRowDrop = async (targetItem: BoardItem) => {
  const sourceId = draggingId.value
  const currentDrop = dropTarget.value
  draggingId.value = null
  dropTarget.value = null

  if (!canReorder.value || isReordering.value || !sourceId || sourceId === targetItem.id) return

  const visible = [...filteredItems.value]
  const fromIndex = visible.findIndex((entry) => entry.id === sourceId)
  const rawToIndex = visible.findIndex((entry) => entry.id === targetItem.id)
  if (fromIndex < 0 || rawToIndex < 0) return

  const [moved] = visible.splice(fromIndex, 1)
  if (!moved) return
  const adjustedTargetIndex = visible.findIndex((entry) => entry.id === targetItem.id)
  const insertIndex = currentDrop?.position === 'after' ? adjustedTargetIndex + 1 : adjustedTargetIndex
  visible.splice(insertIndex, 0, moved)

  await commitVisibleReorder(visible)
}

const moveRowByOffset = async (item: BoardItem, delta: -1 | 1) => {
  if (!canReorder.value || isReordering.value) return
  const visible = [...filteredItems.value]
  const index = visible.findIndex((entry) => entry.id === item.id)
  const nextIndex = index + delta
  if (index < 0 || nextIndex < 0 || nextIndex >= visible.length) return
  const [moved] = visible.splice(index, 1)
  if (!moved) return
  visible.splice(nextIndex, 0, moved)
  await commitVisibleReorder(visible)
}

const formatShortTimestamp = (iso: string): string => {
  const dt = new Date(iso)
  if (Number.isNaN(dt.getTime())) return ''
  const now = new Date()
  const m = String(dt.getMonth() + 1).padStart(2, '0')
  const d = String(dt.getDate()).padStart(2, '0')
  const hh = String(dt.getHours()).padStart(2, '0')
  const mm = String(dt.getMinutes()).padStart(2, '0')
  if (dt.getFullYear() !== now.getFullYear()) {
    return `${String(dt.getFullYear()).slice(-2)}/${m}/${d} ${hh}:${mm}`
  }
  return `${m}/${d} ${hh}:${mm}`
}

const formatFullTimestamp = (iso: string): string => {
  const dt = new Date(iso)
  if (Number.isNaN(dt.getTime())) return ''
  const y = dt.getFullYear()
  const m = String(dt.getMonth() + 1).padStart(2, '0')
  const d = String(dt.getDate()).padStart(2, '0')
  const hh = String(dt.getHours()).padStart(2, '0')
  const mm = String(dt.getMinutes()).padStart(2, '0')
  return `${y}-${m}-${d} ${hh}:${mm}`
}

const persistDetailPatch = async (
  targetId: string,
  payload: {
    title: string
    project: string | null
    notes: string | null
    priority: BoardPriority
  },
  expectedRevision?: number
) => {
  const current = items.value.find((entry) => entry.id === targetId)
  if (!current) return
  if (
    payload.title === current.title &&
    payload.project === (current.project ?? null) &&
    payload.notes === (current.notes ?? null) &&
    payload.priority === current.priority
  ) {
    return
  }

  const snapshot = { ...current, attachments: [...current.attachments] }
  const nowIso = new Date().toISOString()
  items.value = items.value.map((cur) =>
    cur.id === targetId
      ? {
          ...cur,
          ...payload,
          updatedAt: nowIso
        }
      : cur
  )

  try {
    const res = await $fetch<{ item: BoardItem }>(`/api/board/items/${targetId}`, {
      method: 'PATCH',
      body: payload
    })
    const updated = normalizeItem(res.item)
    const superseded =
      detailItemId.value === targetId &&
      expectedRevision !== undefined &&
      draftRevision !== expectedRevision
    if (!superseded) {
      items.value = items.value.map((cur) => (cur.id === updated.id ? updated : cur))
    }
  } catch (err) {
    const superseded =
      detailItemId.value === targetId &&
      expectedRevision !== undefined &&
      draftRevision !== expectedRevision
    if (!superseded) {
      items.value = items.value.map((cur) => (cur.id === targetId ? snapshot : cur))
      detailEditError.value = extractErrorMessage(err, '自动保存失败')
    }
  }
}

const flushDetailSave = (options?: {
  target?: BoardItem | null
  allowEmptyTitleRestore?: boolean
}) => {
  clearSaveTimer()
  const target = options?.target !== undefined ? options.target : detailItem.value
  if (!target) return

  const title = draftTitle.value.trim()
  if (!title) {
    if (options?.allowEmptyTitleRestore) {
      draftTitle.value = target.title
      detailEditError.value = null
    } else {
      detailEditError.value = '任务标题不能为空'
    }
    return
  }

  const project = draftProject.value.trim() || null
  const notes = draftNotes.value.trim() || null
  const priority = draftPriority.value
  const rev = draftRevision
  detailEditError.value = null

  void persistDetailPatch(target.id, { title, project, notes, priority }, rev)
}

const scheduleDetailSave = () => {
  draftRevision += 1
  detailEditError.value = null
  clearSaveTimer()
  saveTimer = setTimeout(() => {
    void flushDetailSave()
  }, 450)
}

const selectDraftPriority = (priority: BoardPriority) => {
  draftPriority.value = priority
  draftRevision += 1
  void flushDetailSave()
}

const openDetail = (item: BoardItem) => {
  if (detailItem.value && detailItem.value.id !== item.id) {
    flushDetailSave({ target: detailItem.value, allowEmptyTitleRestore: true })
  }
  detailItemId.value = item.id
  syncDraftFromItem(item)
}

const closeDetail = () => {
  if (detailItem.value) {
    flushDetailSave({ target: detailItem.value, allowEmptyTitleRestore: true })
  }
  clearSaveTimer()
  detailItemId.value = null
  detailEditError.value = null
}

const onDetailFieldKeydown = (e: KeyboardEvent) => {
  if (e.isComposing) return
  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    closeDetail()
    return
  }
  if (e.key === 'Enter' && !(e.target instanceof HTMLTextAreaElement)) {
    e.preventDefault()
    flushDetailSave()
    if (e.target instanceof HTMLElement) {
      e.target.blur()
    }
  }
}

// Lightbox controls
const openLightbox = (images: BoardAttachment[], index: number) => {
  if (images.length === 0) return
  lightboxState.value = {
    images,
    index: Math.max(0, Math.min(index, images.length - 1))
  }
}

const closeLightbox = () => {
  lightboxState.value = null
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

const onWindowKeydown = (e: KeyboardEvent) => {
  if (lightboxState.value) {
    if (e.key === 'Escape') {
      e.preventDefault()
      closeLightbox()
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault()
      stepLightbox(-1)
    } else if (e.key === 'ArrowRight') {
      e.preventDefault()
      stepLightbox(1)
    }
    return
  }

  if (detailItemId.value && e.key === 'Escape') {
    e.preventDefault()
    closeDetail()
  }
}

onMounted(() => {
  window.addEventListener('keydown', onWindowKeydown)
})

onBeforeUnmount(() => {
  if (detailItem.value) {
    flushDetailSave({ target: detailItem.value, allowEmptyTitleRestore: true })
  }
  clearSaveTimer()
  window.removeEventListener('keydown', onWindowKeydown)
})
</script>

<template>
  <section class="ln-viewport">
    <!-- Top Header -->
    <header class="ln-topbar">
      <div class="ln-topbar-left">
        <h1 class="ln-title">任务看板</h1>

        <nav class="ln-view-tabs" role="tablist" aria-label="看板视图">
          <button
            type="button"
            role="tab"
            :aria-selected="activeTab === 'todo'"
            class="ln-view-tab"
            :class="{ 'is-active': activeTab === 'todo' }"
            @click="activeTab = 'todo'"
          >
            <svg class="ln-tab-icon is-todo" viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true">
              <circle cx="8" cy="8" r="5.5" stroke="currentColor" stroke-width="1.6" stroke-dasharray="2.4 2.1" />
            </svg>
            <span>未完成</span>
            <span class="ln-tab-count">{{ tabCounts.todo }}</span>
          </button>

          <button
            type="button"
            role="tab"
            :aria-selected="activeTab === 'done'"
            class="ln-view-tab"
            :class="{ 'is-active': activeTab === 'done' }"
            @click="activeTab = 'done'"
          >
            <svg class="ln-tab-icon is-done" viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true">
              <circle cx="8" cy="8" r="6" fill="currentColor" fill-opacity="0.16" stroke="currentColor" stroke-width="1.4" />
              <path d="M5.2 8.2 7.1 10.1 10.9 6.1" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
            <span>已完成</span>
            <span class="ln-tab-count">{{ tabCounts.done }}</span>
          </button>

          <button
            type="button"
            role="tab"
            :aria-selected="activeTab === 'archived'"
            class="ln-view-tab"
            :class="{ 'is-active': activeTab === 'archived' }"
            @click="activeTab = 'archived'"
          >
            <svg class="ln-tab-icon is-archived" viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true">
              <rect x="2" y="2.5" width="12" height="3" rx="1" stroke="currentColor" stroke-width="1.4" />
              <path d="M3.2 5.5V12.5C3.2 13.05 3.65 13.5 4.2 13.5H11.8C12.35 13.5 12.8 13.05 12.8 12.5V5.5" stroke="currentColor" stroke-width="1.4" />
              <path d="M6.4 8.5H9.6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
            </svg>
            <span>已归档</span>
            <span class="ln-tab-count">{{ tabCounts.archived }}</span>
          </button>
        </nav>
      </div>

      <div class="ln-topbar-right">
        <div class="ln-search-wrap">
          <svg
            class="ln-search-icon"
            viewBox="0 0 16 16"
            width="14"
            height="14"
            fill="none"
            stroke="currentColor"
            stroke-width="1.5"
            aria-hidden="true"
          >
            <circle cx="7" cy="7" r="4.8" />
            <path d="m10.7 10.7 3 3" stroke-linecap="round" />
          </svg>
          <input
            v-model="searchQuery"
            type="search"
            class="ln-search-input"
            placeholder="搜索任务、项目或备注..."
            aria-label="搜索看板任务"
            @keydown.esc="searchQuery = ''"
          >
          <button
            v-if="searchQuery"
            type="button"
            class="ln-search-clear"
            aria-label="清空搜索"
            @click="searchQuery = ''"
          >
            ×
          </button>
        </div>

        <button
          type="button"
          class="ln-refresh-btn"
          :class="{ 'is-spinning': isRefreshing }"
          :disabled="isRefreshing || isLoading"
          title="刷新看板"
          aria-label="刷新看板"
          @click="handleRefresh"
        >
          <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
            <path d="M13.2 8A5.2 5.2 0 1 1 11.7 4.3" stroke-linecap="round" />
            <path d="M12.2 2.2V4.8H9.6" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>
      </div>
    </header>

    <!-- Priority Filter Strip -->
    <div class="ln-filter-bar">
      <div class="ln-filter-inner">
        <div class="ln-filter-group" role="tablist" aria-label="按优先级筛选">
          <button
            type="button"
            role="tab"
            :aria-selected="activePriorityFilter === 'all'"
            class="ln-filter-chip"
            :class="{ 'is-active': activePriorityFilter === 'all' }"
            @click="activePriorityFilter = 'all'"
          >
            <span>全部</span>
            <span class="ln-chip-count">{{ currentTabItems.length }}</span>
          </button>

          <button
            v-for="opt in PRIORITIES"
            :key="opt.value"
            type="button"
            role="tab"
            :aria-selected="activePriorityFilter === opt.value"
            class="ln-filter-chip"
            :class="[`is-${opt.value}`, { 'is-active': activePriorityFilter === opt.value }]"
            @click="activePriorityFilter = opt.value"
          >
            <!-- Priority Signal SVG -->
            <svg
              v-if="opt.value === 'xhigh'"
              class="ln-prio-svg is-xhigh"
              viewBox="0 0 16 16"
              width="14"
              height="14"
              aria-hidden="true"
            >
              <rect x="2" y="2" width="12" height="12" rx="3" fill="currentColor" />
              <path d="M8 4.6V8.6" stroke="#FFFFFF" stroke-width="1.7" stroke-linecap="round" />
              <circle cx="8" cy="11.2" r="0.95" fill="#FFFFFF" />
            </svg>
            <svg
              v-else-if="opt.value === 'high'"
              class="ln-prio-svg is-high"
              viewBox="0 0 16 16"
              width="14"
              height="14"
              aria-hidden="true"
            >
              <rect x="2.5" y="9.5" width="2.4" height="4" rx="0.8" fill="currentColor" />
              <rect x="6.8" y="6.5" width="2.4" height="7" rx="0.8" fill="currentColor" />
              <rect x="11.1" y="3" width="2.4" height="10.5" rx="0.8" fill="currentColor" />
            </svg>
            <svg
              v-else-if="opt.value === 'medium'"
              class="ln-prio-svg is-medium"
              viewBox="0 0 16 16"
              width="14"
              height="14"
              aria-hidden="true"
            >
              <rect x="2.5" y="9.5" width="2.4" height="4" rx="0.8" fill="currentColor" />
              <rect x="6.8" y="6.5" width="2.4" height="7" rx="0.8" fill="currentColor" />
              <rect x="11.1" y="3" width="2.4" height="10.5" rx="0.8" fill="currentColor" opacity="0.22" />
            </svg>
            <svg
              v-else
              class="ln-prio-svg is-low"
              viewBox="0 0 16 16"
              width="14"
              height="14"
              aria-hidden="true"
            >
              <rect x="2.5" y="9.5" width="2.4" height="4" rx="0.8" fill="currentColor" />
              <rect x="6.8" y="6.5" width="2.4" height="7" rx="0.8" fill="currentColor" opacity="0.22" />
              <rect x="11.1" y="3" width="2.4" height="10.5" rx="0.8" fill="currentColor" opacity="0.22" />
            </svg>

            <span>{{ opt.label }}</span>
            <span class="ln-chip-count">{{ priorityCounts[opt.value] }}</span>
          </button>
        </div>
      </div>
    </div>

    <!-- Error Banner -->
    <div v-if="errorMsg" class="ln-error-banner" role="alert">
      <span>{{ errorMsg }}</span>
      <button type="button" class="ln-error-close" @click="errorMsg = null">关闭</button>
    </div>

    <!-- Issue List Canvas -->
    <div class="ln-scroll-canvas">
      <div class="ln-container">
        <div v-if="isLoading && items.length === 0" class="ln-empty-panel">
          正在加载任务看板...
        </div>

        <div v-else-if="filteredItems.length === 0" class="ln-empty-panel">
          <p class="ln-empty-title">
            {{
              normalizedQuery || activePriorityFilter !== 'all'
                ? '没有匹配的任务'
                : activeTab === 'todo'
                  ? '暂无未完成任务'
                  : activeTab === 'done'
                    ? '暂无已完成任务'
                    : '暂无已归档任务'
            }}
          </p>
          <p class="ln-empty-desc">
            {{
              normalizedQuery || activePriorityFilter !== 'all'
                ? '尝试清空搜索关键词或切换回「全部」筛选。'
                : activeTab === 'todo'
                  ? '可通过微信或 Telegram 发送带 task 的消息添加新任务。'
                  : activeTab === 'done'
                    ? '点击未完成任务右侧的「完成」按钮后，任务会出现在这里。'
                    : '点击任务右侧的「归档」按钮后，任务会收纳到这里。'
            }}
          </p>
        </div>

        <div v-else class="ln-issue-surface">
          <article
            v-for="item in filteredItems"
            :key="item.id"
            class="ln-row"
            :class="{
              'is-selected': detailItemId === item.id,
              'is-done': item.status === 'done' && !item.isArchived,
              'is-archived': item.isArchived,
              'is-reorderable': canReorder,
              'is-dragging': draggingId === item.id,
              'is-drop-before': dropTarget?.id === item.id && dropTarget.position === 'before',
              'is-drop-after': dropTarget?.id === item.id && dropTarget.position === 'after'
            }"
            :draggable="canReorder && !isReordering"
            role="button"
            tabindex="0"
            @click="openDetail(item)"
            @keydown.enter.self.prevent="openDetail(item)"
            @keydown.alt.up.self.prevent="moveRowByOffset(item, -1)"
            @keydown.alt.down.self.prevent="moveRowByOffset(item, 1)"
            @dragstart="onRowDragStart(item, $event)"
            @dragover.prevent="onRowDragOver(item, $event)"
            @dragleave="onRowDragLeave(item, $event)"
            @drop.prevent="onRowDrop(item)"
            @dragend="onRowDragEnd"
          >
            <!-- Subtle Drag Handle -->
            <span
              v-if="canReorder"
              class="ln-drag-handle"
              title="拖拽调整排序（聚焦后也可 Alt+↑/↓）"
              aria-hidden="true"
            >
              <svg viewBox="0 0 12 16" width="12" height="14" fill="currentColor">
                <circle cx="3.5" cy="3.5" r="1.15" />
                <circle cx="8.5" cy="3.5" r="1.15" />
                <circle cx="3.5" cy="8" r="1.15" />
                <circle cx="8.5" cy="8" r="1.15" />
                <circle cx="3.5" cy="12.5" r="1.15" />
                <circle cx="8.5" cy="12.5" r="1.15" />
              </svg>
            </span>

            <!-- Left Generous-Hit-Target Completion Checkbox / Archived Marker -->
            <button
              v-if="activeTab === 'todo'"
              type="button"
              class="ln-check-btn"
              :disabled="mutatingIds.has(item.id)"
              title="标记完成"
              aria-label="标记完成"
              @click.stop="completeItem(item)"
            >
              <span class="ln-check-box" aria-hidden="true">
                <svg viewBox="0 0 16 16" width="12" height="12" fill="none">
                  <path d="M3.8 8.3 6.7 11.2 12.2 5.2" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" />
                </svg>
              </span>
            </button>

            <button
              v-else-if="activeTab === 'done'"
              type="button"
              class="ln-check-btn is-checked"
              :disabled="mutatingIds.has(item.id)"
              title="重新打开"
              aria-label="重新打开"
              @click.stop="reopenItem(item)"
            >
              <span class="ln-check-box" aria-hidden="true">
                <svg viewBox="0 0 16 16" width="12" height="12" fill="none">
                  <path d="M3.8 8.3 6.7 11.2 12.2 5.2" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" />
                </svg>
              </span>
            </button>

            <span v-else class="ln-archived-marker" aria-hidden="true">
              <svg viewBox="0 0 16 16" width="15" height="15" fill="none">
                <rect x="2" y="2.5" width="12" height="3" rx="1" stroke="currentColor" stroke-width="1.4" />
                <path d="M3.2 5.5V12.5C3.2 13.05 3.65 13.5 4.2 13.5H11.8C12.35 13.5 12.8 13.05 12.8 12.5V5.5" stroke="currentColor" stroke-width="1.4" />
                <path d="M6.4 8.5H9.6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
              </svg>
            </span>

            <!-- Left / Middle Content -->
            <div class="ln-row-main">
              <div class="ln-row-top">
                <!-- Priority signal (icon-only on row) -->
                <span
                  class="ln-prio-badge"
                  :class="`is-${item.priority}`"
                  :title="`优先级：${PRIORITY_LABEL[item.priority]}`"
                  :aria-label="`优先级：${PRIORITY_LABEL[item.priority]}`"
                >
                  <svg
                    v-if="item.priority === 'xhigh'"
                    class="ln-prio-svg is-xhigh"
                    viewBox="0 0 16 16"
                    width="14"
                    height="14"
                    aria-hidden="true"
                  >
                    <rect x="2" y="2" width="12" height="12" rx="3" fill="currentColor" />
                    <path d="M8 4.6V8.6" stroke="#FFFFFF" stroke-width="1.7" stroke-linecap="round" />
                    <circle cx="8" cy="11.2" r="0.95" fill="#FFFFFF" />
                  </svg>
                  <svg
                    v-else-if="item.priority === 'high'"
                    class="ln-prio-svg is-high"
                    viewBox="0 0 16 16"
                    width="14"
                    height="14"
                    aria-hidden="true"
                  >
                    <rect x="2.5" y="9.5" width="2.4" height="4" rx="0.8" fill="currentColor" />
                    <rect x="6.8" y="6.5" width="2.4" height="7" rx="0.8" fill="currentColor" />
                    <rect x="11.1" y="3" width="2.4" height="10.5" rx="0.8" fill="currentColor" />
                  </svg>
                  <svg
                    v-else-if="item.priority === 'medium'"
                    class="ln-prio-svg is-medium"
                    viewBox="0 0 16 16"
                    width="14"
                    height="14"
                    aria-hidden="true"
                  >
                    <rect x="2.5" y="9.5" width="2.4" height="4" rx="0.8" fill="currentColor" />
                    <rect x="6.8" y="6.5" width="2.4" height="7" rx="0.8" fill="currentColor" />
                    <rect x="11.1" y="3" width="2.4" height="10.5" rx="0.8" fill="currentColor" opacity="0.22" />
                  </svg>
                  <svg
                    v-else
                    class="ln-prio-svg is-low"
                    viewBox="0 0 16 16"
                    width="14"
                    height="14"
                    aria-hidden="true"
                  >
                    <rect x="2.5" y="9.5" width="2.4" height="4" rx="0.8" fill="currentColor" />
                    <rect x="6.8" y="6.5" width="2.4" height="7" rx="0.8" fill="currentColor" opacity="0.22" />
                    <rect x="11.1" y="3" width="2.4" height="10.5" rx="0.8" fill="currentColor" opacity="0.22" />
                  </svg>
                </span>

                <!-- Title -->
                <h2 class="ln-row-title">{{ item.title }}</h2>
              </div>

              <!-- Notes Preview -->
              <p v-if="item.notes" class="ln-row-notes">{{ item.notes }}</p>

              <!-- Thumbnails & Timestamp -->
              <div class="ln-row-meta">
                <div v-if="item.attachments.length > 0" class="ln-thumb-strip">
                  <button
                    v-for="(att, idx) in item.attachments.slice(0, 3)"
                    :key="att.id"
                    type="button"
                    class="ln-thumb-btn"
                    :aria-label="`查看大图 ${att.originalName}`"
                    @click.stop="openLightbox(item.attachments, idx)"
                    @keydown.enter.stop.prevent="openLightbox(item.attachments, idx)"
                  >
                    <img
                      :src="att.url"
                      :alt="att.originalName"
                      class="ln-thumb-img"
                      loading="lazy"
                    >
                    <span
                      v-if="idx === 2 && item.attachments.length > 3"
                      class="ln-thumb-more"
                    >
                      +{{ item.attachments.length - 3 }}
                    </span>
                  </button>
                </div>

                <time
                  class="ln-row-time"
                  :datetime="activeTab === 'done' ? (item.completedAt || item.updatedAt) : item.createdAt"
                  :title="`创建于 ${formatFullTimestamp(item.createdAt)}`"
                >
                  {{ formatShortTimestamp(activeTab === 'done' ? (item.completedAt || item.updatedAt) : item.createdAt) }}
                </time>
              </div>
            </div>

            <!-- Right Side Project Tag & Quiet Archive / Restore Action -->
            <div class="ln-row-actions">
              <span
                v-if="item.project"
                class="ln-project-badge"
                :class="`is-tone-${projectTone(item.project)}`"
              >
                {{ item.project }}
              </span>

              <button
                v-if="activeTab !== 'archived'"
                type="button"
                class="ln-row-action-btn"
                :disabled="mutatingIds.has(item.id)"
                @click.stop="archiveItem(item)"
              >
                <svg viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true">
                  <rect x="2" y="2.5" width="12" height="3" rx="1" stroke="currentColor" stroke-width="1.4" />
                  <path d="M3.2 5.5V12.5C3.2 13.05 3.65 13.5 4.2 13.5H11.8C12.35 13.5 12.8 13.05 12.8 12.5V5.5" stroke="currentColor" stroke-width="1.4" />
                  <path d="M6.4 8.5H9.6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
                </svg>
                <span>归档</span>
              </button>

              <button
                v-else
                type="button"
                class="ln-row-action-btn is-restore"
                :disabled="mutatingIds.has(item.id)"
                @click.stop="unarchiveItem(item)"
              >
                <svg viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true">
                  <rect x="2" y="2.5" width="12" height="3" rx="1" stroke="currentColor" stroke-width="1.4" />
                  <path d="M3.2 5.5V12.5C3.2 13.05 3.65 13.5 4.2 13.5H11.8C12.35 13.5 12.8 13.05 12.8 12.5V5.5" stroke="currentColor" stroke-width="1.4" />
                  <path d="M8 11.2V7.4M6.3 9L8 7.3L9.7 9" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
                </svg>
                <span>取消归档</span>
              </button>
            </div>
          </article>
        </div>
      </div>
    </div>

    <!-- Linear Right Detail Panel -->
    <Teleport to="body">
      <Transition name="ln-drawer">
        <div
          v-if="detailItem"
          class="ln-detail-backdrop"
          role="dialog"
          aria-modal="true"
          :aria-label="detailItem.title"
          @click.self="closeDetail"
        >
          <aside class="ln-detail-panel">
            <header class="ln-detail-head">
              <div class="ln-detail-id-row">
                <span class="ln-detail-status-pill" :class="detailItem.isArchived ? 'is-archived' : `is-${detailItem.status}`">
                  {{ detailItem.isArchived ? '已归档' : detailItem.status === 'done' ? '已完成' : '未完成' }}
                </span>
              </div>

              <button
                type="button"
                class="ln-detail-close"
                aria-label="关闭详情面板"
                @click="closeDetail"
              >
                <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
                  <path d="M4 4l8 8M12 4l-8 8" stroke-linecap="round" />
                </svg>
              </button>
            </header>

            <!-- Prominent Actions Bar inside Detail Panel -->
            <div class="ln-detail-actions">
              <template v-if="detailItem.isArchived">
                <button
                  type="button"
                  class="ln-btn ln-btn-reopen"
                  :disabled="mutatingIds.has(detailItem.id)"
                  @click="unarchiveItem(detailItem)"
                >
                  <svg viewBox="0 0 16 16" width="16" height="16" fill="none" aria-hidden="true">
                    <rect x="2" y="2.5" width="12" height="3" rx="1" stroke="currentColor" stroke-width="1.4" />
                    <path d="M3.2 5.5V12.5C3.2 13.05 3.65 13.5 4.2 13.5H11.8C12.35 13.5 12.8 13.05 12.8 12.5V5.5" stroke="currentColor" stroke-width="1.4" />
                    <path d="M8 11.2V7.4M6.3 9L8 7.3L9.7 9" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
                  </svg>
                  <span>取消归档</span>
                </button>
              </template>

              <template v-else-if="detailItem.status === 'todo'">
                <button
                  type="button"
                  class="ln-btn ln-btn-complete"
                  :disabled="mutatingIds.has(detailItem.id)"
                  @click="completeItem(detailItem)"
                >
                  <svg viewBox="0 0 16 16" width="16" height="16" fill="none" aria-hidden="true">
                    <circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.6" />
                    <path d="M5.2 8.2 7.1 10.1 10.9 6.1" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" />
                  </svg>
                  <span>完成</span>
                </button>

                <button
                  type="button"
                  class="ln-btn ln-btn-archive"
                  :disabled="mutatingIds.has(detailItem.id)"
                  @click="archiveItem(detailItem)"
                >
                  <svg viewBox="0 0 16 16" width="16" height="16" fill="none" aria-hidden="true">
                    <rect x="2" y="2.5" width="12" height="3" rx="1" stroke="currentColor" stroke-width="1.4" />
                    <path d="M3.2 5.5V12.5C3.2 13.05 3.65 13.5 4.2 13.5H11.8C12.35 13.5 12.8 13.05 12.8 12.5V5.5" stroke="currentColor" stroke-width="1.4" />
                    <path d="M6.4 8.5H9.6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
                  </svg>
                  <span>归档</span>
                </button>
              </template>

              <template v-else>
                <button
                  type="button"
                  class="ln-btn ln-btn-reopen"
                  :disabled="mutatingIds.has(detailItem.id)"
                  @click="reopenItem(detailItem)"
                >
                  <svg viewBox="0 0 16 16" width="16" height="16" fill="none" aria-hidden="true">
                    <path d="M3.2 7.8A4.8 4.8 0 1 1 4.6 11.4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
                    <path d="M2.5 5.2V8.2H5.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
                  </svg>
                  <span>重开</span>
                </button>

                <button
                  type="button"
                  class="ln-btn ln-btn-archive"
                  :disabled="mutatingIds.has(detailItem.id)"
                  @click="archiveItem(detailItem)"
                >
                  <svg viewBox="0 0 16 16" width="16" height="16" fill="none" aria-hidden="true">
                    <rect x="2" y="2.5" width="12" height="3" rx="1" stroke="currentColor" stroke-width="1.4" />
                    <path d="M3.2 5.5V12.5C3.2 13.05 3.65 13.5 4.2 13.5H11.8C12.35 13.5 12.8 13.05 12.8 12.5V5.5" stroke="currentColor" stroke-width="1.4" />
                    <path d="M6.4 8.5H9.6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
                  </svg>
                  <span>归档</span>
                </button>
              </template>
            </div>

            <div class="ln-detail-body">
              <div class="ln-inspector-field">
                <label class="ln-detail-label" for="ln-draft-title">任务标题</label>
                <input
                  id="ln-draft-title"
                  v-model="draftTitle"
                  type="text"
                  class="ln-inspector-input"
                  placeholder="任务标题"
                  @input="scheduleDetailSave"
                  @blur="flushDetailSave()"
                  @keydown="onDetailFieldKeydown"
                >
              </div>

              <div class="ln-inspector-field">
                <label class="ln-detail-label" for="ln-draft-project">所属项目</label>
                <input
                  id="ln-draft-project"
                  v-model="draftProject"
                  type="text"
                  list="ln-project-options"
                  class="ln-inspector-input is-project"
                  placeholder="项目名称（可选）"
                  @input="scheduleDetailSave"
                  @change="flushDetailSave()"
                  @blur="flushDetailSave()"
                  @keydown="onDetailFieldKeydown"
                >
                <datalist id="ln-project-options">
                  <option v-for="proj in knownProjects" :key="proj" :value="proj" />
                </datalist>
              </div>

              <div class="ln-inspector-field">
                <span class="ln-detail-label">优先级</span>
                <div class="ln-inspector-prio-group" role="group" aria-label="调整任务优先级">
                  <button
                    v-for="opt in PRIORITIES"
                    :key="opt.value"
                    type="button"
                    class="ln-inspector-prio-btn"
                    :class="[`is-${opt.value}`, { 'is-active': draftPriority === opt.value }]"
                    @click="selectDraftPriority(opt.value)"
                  >
                    <svg
                      v-if="opt.value === 'xhigh'"
                      class="ln-prio-svg is-xhigh"
                      viewBox="0 0 16 16"
                      width="13"
                      height="13"
                      aria-hidden="true"
                    >
                      <rect x="2" y="2" width="12" height="12" rx="3" fill="currentColor" />
                      <path d="M8 4.6V8.6" stroke="#FFFFFF" stroke-width="1.7" stroke-linecap="round" />
                      <circle cx="8" cy="11.2" r="0.95" fill="#FFFFFF" />
                    </svg>
                    <svg
                      v-else-if="opt.value === 'high'"
                      class="ln-prio-svg is-high"
                      viewBox="0 0 16 16"
                      width="13"
                      height="13"
                      aria-hidden="true"
                    >
                      <rect x="2.5" y="9.5" width="2.4" height="4" rx="0.8" fill="currentColor" />
                      <rect x="6.8" y="6.5" width="2.4" height="7" rx="0.8" fill="currentColor" />
                      <rect x="11.1" y="3" width="2.4" height="10.5" rx="0.8" fill="currentColor" />
                    </svg>
                    <svg
                      v-else-if="opt.value === 'medium'"
                      class="ln-prio-svg is-medium"
                      viewBox="0 0 16 16"
                      width="13"
                      height="13"
                      aria-hidden="true"
                    >
                      <rect x="2.5" y="9.5" width="2.4" height="4" rx="0.8" fill="currentColor" />
                      <rect x="6.8" y="6.5" width="2.4" height="7" rx="0.8" fill="currentColor" />
                      <rect x="11.1" y="3" width="2.4" height="10.5" rx="0.8" fill="currentColor" opacity="0.22" />
                    </svg>
                    <svg
                      v-else
                      class="ln-prio-svg is-low"
                      viewBox="0 0 16 16"
                      width="13"
                      height="13"
                      aria-hidden="true"
                    >
                      <rect x="2.5" y="9.5" width="2.4" height="4" rx="0.8" fill="currentColor" />
                      <rect x="6.8" y="6.5" width="2.4" height="7" rx="0.8" fill="currentColor" opacity="0.22" />
                      <rect x="11.1" y="3" width="2.4" height="10.5" rx="0.8" fill="currentColor" opacity="0.22" />
                    </svg>
                    <span>{{ opt.label }}</span>
                  </button>
                </div>
              </div>

              <div class="ln-inspector-field">
                <label class="ln-detail-label" for="ln-draft-notes">备注详情</label>
                <textarea
                  id="ln-draft-notes"
                  v-model="draftNotes"
                  class="ln-inspector-textarea"
                  rows="5"
                  placeholder="添加备注..."
                  @input="scheduleDetailSave"
                  @blur="flushDetailSave()"
                  @keydown="onDetailFieldKeydown"
                />
              </div>

              <p v-if="detailEditError" class="ln-inspector-error" role="alert">
                {{ detailEditError }}
              </p>

              <div v-if="detailItem.attachments.length > 0" class="ln-detail-section">
                <div class="ln-detail-label">附图 ({{ detailItem.attachments.length }})</div>
                <div class="ln-detail-gallery">
                  <button
                    v-for="(att, idx) in detailItem.attachments"
                    :key="att.id"
                    type="button"
                    class="ln-gallery-btn"
                    :aria-label="`查看大图 ${att.originalName}`"
                    @click="openLightbox(detailItem.attachments, idx)"
                  >
                    <img :src="att.url" :alt="att.originalName" class="ln-gallery-img" loading="lazy">
                  </button>
                </div>
              </div>

              <div class="ln-detail-meta">
                <div class="ln-meta-row">
                  <span class="ln-meta-key">当前优先级</span>
                  <span class="ln-prio-badge" :class="`is-${detailItem.priority}`">
                    {{ PRIORITY_LABEL[detailItem.priority] }}
                  </span>
                </div>
                <div class="ln-meta-row">
                  <span class="ln-meta-key">创建时间</span>
                  <span class="ln-meta-val">{{ formatFullTimestamp(detailItem.createdAt) }}</span>
                </div>
                <div v-if="detailItem.completedAt" class="ln-meta-row">
                  <span class="ln-meta-key">完成时间</span>
                  <span class="ln-meta-val">{{ formatFullTimestamp(detailItem.completedAt) }}</span>
                </div>
              </div>
            </div>
          </aside>
        </div>
      </Transition>
    </Teleport>

    <!-- Linear Lightbox Modal -->
    <Teleport to="body">
      <div
        v-if="lightboxImage && lightboxState"
        class="ln-lightbox"
        role="dialog"
        aria-modal="true"
        :aria-label="lightboxImage.originalName"
        @click.self="closeLightbox"
      >
        <template v-if="lightboxState.images.length > 1">
          <button
            v-for="direction in [-1, 1]"
            :key="direction"
            type="button"
            class="ln-lightbox-arrow"
            :class="direction < 0 ? 'is-prev' : 'is-next'"
            :aria-label="direction < 0 ? '上一张' : '下一张'"
            @click="stepLightbox(direction)"
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path :d="direction < 0 ? 'M15 5l-7 7 7 7' : 'M9 5l7 7-7 7'" />
            </svg>
          </button>
        </template>

        <div class="ln-lightbox-frame">
          <img
            :src="lightboxImage.url"
            :alt="lightboxImage.originalName"
            class="ln-lightbox-img"
          >
          <div class="ln-lightbox-bar">
            <span class="ln-lightbox-name" aria-live="polite">
              <span class="ln-lightbox-counter">
                {{ lightboxState.index + 1 }} / {{ lightboxState.images.length }}
              </span>
              {{ lightboxImage.originalName }}
            </span>
            <div class="ln-lightbox-actions">
              <a
                :href="lightboxImage.url"
                :download="lightboxImage.originalName"
                class="ln-lightbox-btn"
              >
                下载原图
              </a>
              <button
                type="button"
                class="ln-lightbox-btn"
                @click="closeLightbox"
              >
                关闭
              </button>
            </div>
          </div>
        </div>
      </div>
    </Teleport>
  </section>
</template>

<style>
/* Linear Light Palette (default) */
.ln-viewport,
.ln-detail-backdrop,
.ln-lightbox {
  --ln-canvas: #F7F8FA;
  --ln-surface: #FFFFFF;
  --ln-surface-hover: #F2F4F8;
  --ln-surface-elevated: #FFFFFF;
  --ln-surface-subtle: #EFF1F5;
  --ln-border: rgba(15, 23, 42, 0.08);
  --ln-border-strong: rgba(15, 23, 42, 0.16);
  --ln-ink: #111318;
  --ln-muted: #626875;
  --ln-accent: #5E6AD2;
  --ln-accent-soft: rgba(94, 106, 210, 0.12);
  --ln-urgent: #E5484D;
  --ln-urgent-soft: rgba(229, 72, 77, 0.12);
  --ln-high: #F2994A;
  --ln-high-soft: rgba(242, 153, 74, 0.14);
  --ln-emerald: #3A9A6E;
  --ln-emerald-soft: rgba(58, 154, 110, 0.12);
  --ln-pt0-bg: rgba(94, 106, 210, 0.11);
  --ln-pt0-fg: #3F4BB5;
  --ln-pt0-bd: rgba(94, 106, 210, 0.24);
  --ln-pt1-bg: rgba(46, 154, 106, 0.11);
  --ln-pt1-fg: #1F7852;
  --ln-pt1-bd: rgba(46, 154, 106, 0.24);
  --ln-pt2-bg: rgba(217, 130, 43, 0.12);
  --ln-pt2-fg: #A65A12;
  --ln-pt2-bd: rgba(217, 130, 43, 0.26);
  --ln-pt3-bg: rgba(201, 93, 132, 0.11);
  --ln-pt3-fg: #A1355E;
  --ln-pt3-bd: rgba(201, 93, 132, 0.24);
  --ln-pt4-bg: rgba(56, 140, 200, 0.11);
  --ln-pt4-fg: #1E679B;
  --ln-pt4-bd: rgba(56, 140, 200, 0.24);
  --ln-pt5-bg: rgba(139, 108, 232, 0.11);
  --ln-pt5-fg: #6442B8;
  --ln-pt5-bd: rgba(139, 108, 232, 0.24);
  --ln-pt6-bg: rgba(15, 118, 110, 0.11);
  --ln-pt6-fg: #0F766E;
  --ln-pt6-bd: rgba(15, 118, 110, 0.24);
  --ln-pt7-bg: rgba(234, 88, 12, 0.11);
  --ln-pt7-fg: #C2410C;
  --ln-pt7-bd: rgba(234, 88, 12, 0.24);
  --ln-pt8-bg: rgba(37, 99, 235, 0.11);
  --ln-pt8-fg: #1D4ED8;
  --ln-pt8-bd: rgba(37, 99, 235, 0.24);
  --ln-pt9-bg: rgba(101, 163, 13, 0.12);
  --ln-pt9-fg: #4D7C0F;
  --ln-pt9-bd: rgba(101, 163, 13, 0.26);
  --ln-pt10-bg: rgba(192, 38, 211, 0.11);
  --ln-pt10-fg: #A21CAF;
  --ln-pt10-bd: rgba(192, 38, 211, 0.24);
  --ln-pt11-bg: rgba(202, 138, 4, 0.13);
  --ln-pt11-fg: #92610A;
  --ln-pt11-bd: rgba(202, 138, 4, 0.27);
  --ln-pt12-bg: rgba(8, 145, 178, 0.11);
  --ln-pt12-fg: #0E7490;
  --ln-pt12-bd: rgba(8, 145, 178, 0.24);
  --ln-pt13-bg: rgba(225, 29, 72, 0.11);
  --ln-pt13-fg: #BE123C;
  --ln-pt13-bd: rgba(225, 29, 72, 0.24);
  --ln-pt14-bg: rgba(79, 70, 229, 0.11);
  --ln-pt14-fg: #4338CA;
  --ln-pt14-bd: rgba(79, 70, 229, 0.24);
  --ln-pt15-bg: rgba(147, 51, 234, 0.11);
  --ln-pt15-fg: #7E22CE;
  --ln-pt15-bd: rgba(147, 51, 234, 0.24);
  --ln-shadow: 0 1px 2px rgba(15, 23, 42, 0.06);
  --ln-panel-shadow: -8px 0 32px rgba(15, 23, 42, 0.12);
}

/* Linear Obsidian Dark Palette */
:root[data-theme='dark'] .ln-viewport,
:root[data-theme='dark'] .ln-detail-backdrop,
:root[data-theme='dark'] .ln-lightbox {
  color-scheme: dark;
  --ln-canvas: #0D0E12;
  --ln-surface: #13151B;
  --ln-surface-hover: #1A1D25;
  --ln-surface-elevated: #1D202A;
  --ln-surface-subtle: #181B23;
  --ln-border: rgba(255, 255, 255, 0.07);
  --ln-border-strong: rgba(255, 255, 255, 0.14);
  --ln-ink: #EEEFF2;
  --ln-muted: #8A8F98;
  --ln-accent: #5E6AD2;
  --ln-accent-soft: rgba(94, 106, 210, 0.18);
  --ln-urgent: #E5484D;
  --ln-urgent-soft: rgba(229, 72, 77, 0.16);
  --ln-high: #F2994A;
  --ln-high-soft: rgba(242, 153, 74, 0.16);
  --ln-emerald: #3A9A6E;
  --ln-emerald-soft: rgba(58, 154, 110, 0.16);
  --ln-pt0-bg: rgba(110, 123, 226, 0.18);
  --ln-pt0-fg: #A8B3FF;
  --ln-pt0-bd: rgba(110, 123, 226, 0.30);
  --ln-pt1-bg: rgba(58, 154, 110, 0.18);
  --ln-pt1-fg: #73D9AA;
  --ln-pt1-bd: rgba(58, 154, 110, 0.30);
  --ln-pt2-bg: rgba(217, 130, 43, 0.18);
  --ln-pt2-fg: #F5BC7A;
  --ln-pt2-bd: rgba(217, 130, 43, 0.30);
  --ln-pt3-bg: rgba(201, 93, 132, 0.18);
  --ln-pt3-fg: #F399B9;
  --ln-pt3-bd: rgba(201, 93, 132, 0.30);
  --ln-pt4-bg: rgba(75, 148, 198, 0.18);
  --ln-pt4-fg: #82C8FA;
  --ln-pt4-bd: rgba(75, 148, 198, 0.30);
  --ln-pt5-bg: rgba(149, 117, 222, 0.18);
  --ln-pt5-fg: #C7B3FF;
  --ln-pt5-bd: rgba(149, 117, 222, 0.30);
  --ln-pt6-bg: rgba(45, 212, 191, 0.17);
  --ln-pt6-fg: #5EEAD4;
  --ln-pt6-bd: rgba(45, 212, 191, 0.30);
  --ln-pt7-bg: rgba(251, 146, 60, 0.18);
  --ln-pt7-fg: #FDA47E;
  --ln-pt7-bd: rgba(251, 146, 60, 0.30);
  --ln-pt8-bg: rgba(96, 165, 250, 0.18);
  --ln-pt8-fg: #93C5FD;
  --ln-pt8-bd: rgba(96, 165, 250, 0.30);
  --ln-pt9-bg: rgba(163, 230, 53, 0.16);
  --ln-pt9-fg: #BEF264;
  --ln-pt9-bd: rgba(163, 230, 53, 0.28);
  --ln-pt10-bg: rgba(232, 121, 249, 0.17);
  --ln-pt10-fg: #F0ABFC;
  --ln-pt10-bd: rgba(232, 121, 249, 0.30);
  --ln-pt11-bg: rgba(251, 191, 36, 0.17);
  --ln-pt11-fg: #FCD34D;
  --ln-pt11-bd: rgba(251, 191, 36, 0.30);
  --ln-pt12-bg: rgba(34, 211, 238, 0.17);
  --ln-pt12-fg: #67E8F9;
  --ln-pt12-bd: rgba(34, 211, 238, 0.30);
  --ln-pt13-bg: rgba(251, 113, 133, 0.18);
  --ln-pt13-fg: #FDA4AF;
  --ln-pt13-bd: rgba(251, 113, 133, 0.30);
  --ln-pt14-bg: rgba(129, 140, 248, 0.18);
  --ln-pt14-fg: #A5B4FC;
  --ln-pt14-bd: rgba(129, 140, 248, 0.30);
  --ln-pt15-bg: rgba(192, 132, 252, 0.18);
  --ln-pt15-fg: #D8B4FE;
  --ln-pt15-bd: rgba(192, 132, 252, 0.30);
  --ln-shadow: 0 1px 2px rgba(0, 0, 0, 0.35);
  --ln-panel-shadow: -12px 0 40px rgba(0, 0, 0, 0.55);
}
</style>

<style scoped>
.ln-viewport {
  flex: 1;
  min-height: 0;
  width: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--ln-canvas);
  color: var(--ln-ink);
}

/* Header */
.ln-topbar {
  flex-shrink: 0;
  min-height: 54px;
  padding: 8px 20px;
  border-bottom: 1px solid var(--ln-border);
  background: var(--ln-surface);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}

.ln-topbar-left {
  display: flex;
  align-items: center;
  gap: 16px;
  min-width: 0;
  flex-wrap: wrap;
}

.ln-title {
  margin: 0;
  font-size: 15.5px;
  font-weight: 650;
  letter-spacing: -0.01em;
  color: var(--ln-ink);
  white-space: nowrap;
}

.ln-view-tabs {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0;
  border: none;
  border-radius: 0;
  background: transparent;
}

.ln-view-tab {
  height: 36px;
  padding: 0 10px;
  border: none;
  border-radius: 0;
  background: transparent;
  color: var(--ln-muted);
  font-size: 13px;
  font-weight: 550;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
  transition: color 120ms ease, box-shadow 120ms ease;
}

.ln-view-tab:hover {
  color: var(--ln-ink);
}

.ln-view-tab.is-active {
  background: transparent;
  color: var(--ln-ink);
  box-shadow: inset 0 -2px 0 var(--ln-ink);
}

.ln-tab-icon.is-todo {
  color: var(--ln-accent);
}

.ln-tab-icon.is-done {
  color: var(--ln-emerald);
}

.ln-tab-icon.is-archived {
  color: var(--ln-muted);
}

.ln-tab-count {
  font-family: var(--wb-font-mono);
  font-size: 11.5px;
  color: var(--ln-muted);
}

.ln-topbar-right {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.ln-search-wrap {
  position: relative;
  width: 240px;
  max-width: 100%;
  display: flex;
  align-items: center;
}

.ln-search-icon {
  position: absolute;
  left: 10px;
  color: var(--ln-muted);
  pointer-events: none;
}

.ln-search-input {
  width: 100%;
  height: 32px;
  padding: 0 28px 0 30px;
  border: 1px solid var(--ln-border);
  border-radius: 3px;
  background: var(--ln-canvas);
  color: var(--ln-ink);
  font-size: 13px;
  outline: none;
  transition: border-color 120ms ease, background-color 120ms ease;
}

.ln-search-input::placeholder {
  color: var(--ln-muted);
}

.ln-search-input:focus {
  border-color: var(--ln-accent);
  background: var(--ln-surface);
}

.ln-search-input::-webkit-search-cancel-button {
  -webkit-appearance: none;
}

.ln-search-clear {
  position: absolute;
  right: 4px;
  width: 24px;
  height: 24px;
  padding: 0;
  border: none;
  border-radius: 2px;
  background: transparent;
  color: var(--ln-muted);
  font-size: 15px;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.ln-search-clear:hover {
  color: var(--ln-ink);
  background: var(--ln-surface-hover);
}

.ln-refresh-btn {
  width: 32px;
  height: 32px;
  padding: 0;
  border: 1px solid var(--ln-border);
  border-radius: 3px;
  background: var(--ln-surface-elevated);
  color: var(--ln-muted);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  transition: color 120ms ease, border-color 120ms ease, background-color 120ms ease;
}

.ln-refresh-btn:hover:not(:disabled) {
  color: var(--ln-ink);
  border-color: var(--ln-border-strong);
  background: var(--ln-surface-hover);
}

.ln-refresh-btn:disabled {
  opacity: 0.55;
  cursor: default;
}

.ln-refresh-btn.is-spinning svg {
  animation: ln-spin 700ms linear infinite;
}

@keyframes ln-spin {
  to {
    transform: rotate(360deg);
  }
}

/* Priority Filter Bar */
.ln-filter-bar {
  flex-shrink: 0;
  border-bottom: 1px solid var(--ln-border);
  background: var(--ln-surface);
  padding: 8px 20px;
}

.ln-filter-inner {
  max-width: 1080px;
  margin: 0 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.ln-filter-group {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.ln-filter-chip {
  height: 28px;
  padding: 0 9px;
  border: none;
  border-radius: 2px;
  background: transparent;
  color: var(--ln-muted);
  font-size: 12px;
  font-weight: 550;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
  transition: background-color 120ms ease, color 120ms ease;
}

.ln-filter-chip:hover {
  color: var(--ln-ink);
  background: var(--ln-surface-hover);
}

.ln-filter-chip.is-active {
  background: var(--ln-surface-subtle);
  color: var(--ln-ink);
}

.ln-filter-chip.is-xhigh.is-active {
  background: var(--ln-urgent-soft);
  color: var(--ln-urgent);
}

.ln-filter-chip.is-high.is-active {
  background: var(--ln-high-soft);
  color: var(--ln-high);
}

.ln-filter-chip.is-medium.is-active {
  background: var(--ln-accent-soft);
  color: var(--ln-accent);
}

.ln-chip-count {
  font-family: var(--wb-font-mono);
  font-size: 11px;
  opacity: 0.78;
}

/* Priority Signal SVGs */
.ln-prio-svg.is-xhigh {
  color: var(--ln-urgent);
}

.ln-prio-svg.is-high {
  color: var(--ln-high);
}

.ln-prio-svg.is-medium {
  color: var(--ln-accent);
}

.ln-prio-svg.is-low {
  color: var(--ln-muted);
}

/* Error Banner */
.ln-error-banner {
  flex-shrink: 0;
  padding: 9px 20px;
  border-bottom: 1px solid rgba(229, 72, 77, 0.35);
  background: var(--ln-urgent-soft);
  color: var(--ln-urgent);
  font-size: 13px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.ln-error-close {
  height: 26px;
  padding: 0 10px;
  border: 1px solid rgba(229, 72, 77, 0.4);
  border-radius: 2px;
  background: transparent;
  color: var(--ln-urgent);
  font-size: 12px;
  font-weight: 600;
}

/* Scrollable Issue Canvas */
.ln-scroll-canvas {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 18px 20px 32px;
}

.ln-container {
  max-width: 1080px;
  margin: 0 auto;
}

.ln-empty-panel {
  border: 1px solid var(--ln-border);
  border-radius: 2px;
  background: var(--ln-surface);
  padding: 64px 24px;
  text-align: center;
  color: var(--ln-muted);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}

.ln-empty-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--ln-ink);
}

.ln-empty-desc {
  margin: 0;
  max-width: 48ch;
  font-size: 13px;
  line-height: 1.6;
}

.ln-issue-surface {
  display: flex;
  flex-direction: column;
  gap: 14px;
  background: transparent;
  border: none;
  box-shadow: none;
  overflow: visible;
}

.ln-row {
  position: relative;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 15px 18px;
  background: var(--ln-surface);
  border: 1px solid var(--ln-border);
  border-radius: 2px;
  cursor: pointer;
  transition: background-color 110ms ease, border-color 110ms ease, opacity 120ms ease;
  outline: none;
}

.ln-row.is-dragging {
  opacity: 0.42;
}

.ln-row.is-drop-before::before,
.ln-row.is-drop-after::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  height: 2px;
  background: var(--ln-accent);
  pointer-events: none;
}

.ln-row.is-drop-before::before {
  top: -8px;
}

.ln-row.is-drop-after::after {
  bottom: -8px;
}

.ln-drag-handle {
  width: 14px;
  height: 22px;
  margin: 1px 0 0 -6px;
  color: var(--ln-muted);
  opacity: 0.24;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  cursor: grab;
  transition: opacity 120ms ease, color 120ms ease;
}

.ln-row:hover .ln-drag-handle {
  opacity: 0.78;
}

.ln-row:active .ln-drag-handle {
  cursor: grabbing;
}

.ln-check-btn {
  width: 36px;
  height: 36px;
  margin: -6px 0 -6px -8px;
  padding: 0;
  border: none;
  border-radius: 3px;
  background: transparent;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  cursor: pointer;
}

.ln-check-btn:disabled {
  opacity: 0.45;
  cursor: default;
}

.ln-check-box {
  width: 20px;
  height: 20px;
  border-radius: 3px;
  border: 1.5px solid var(--ln-border-strong);
  background: var(--ln-canvas);
  color: var(--ln-ink);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: border-color 120ms ease, background-color 120ms ease, color 120ms ease, transform 80ms ease;
}

.ln-check-box svg {
  opacity: 0;
  transition: opacity 120ms ease;
}

.ln-check-btn:hover:not(:disabled) .ln-check-box,
.ln-check-btn:focus-visible .ln-check-box {
  border-color: var(--ln-ink);
  background: var(--ln-surface-hover);
}

.ln-check-btn:hover:not(:disabled) .ln-check-box svg,
.ln-check-btn:focus-visible .ln-check-box svg {
  opacity: 0.78;
}

.ln-check-btn:active:not(:disabled) .ln-check-box {
  transform: scale(0.94);
}

.ln-check-btn.is-checked .ln-check-box {
  border-color: var(--ln-emerald);
  background: var(--ln-emerald);
  color: #FFFFFF;
}

.ln-check-btn.is-checked .ln-check-box svg {
  opacity: 1;
}

.ln-check-btn.is-checked:hover:not(:disabled) .ln-check-box {
  opacity: 0.85;
}

.ln-archived-marker {
  width: 24px;
  height: 24px;
  margin-top: 0;
  color: var(--ln-muted);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.ln-row:hover {
  background: var(--ln-surface-hover);
  border-color: var(--ln-border-strong);
}

.ln-row.is-selected {
  background: var(--ln-surface-hover);
  border-color: var(--ln-border-strong);
  box-shadow: inset 2px 0 0 var(--ln-accent);
}

.ln-row:focus-visible {
  box-shadow: inset 0 0 0 2px var(--ln-accent);
}

.ln-row-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ln-row-top {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex-wrap: wrap;
}

.ln-prio-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 0;
  border-radius: 0;
  border: none;
  background: transparent;
  color: var(--ln-ink);
  font-size: 11.5px;
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
  flex-shrink: 0;
}

.ln-prio-badge.is-xhigh {
  color: var(--ln-urgent);
}

.ln-prio-badge.is-high {
  color: var(--ln-high);
}

.ln-prio-badge.is-medium {
  color: var(--ln-accent);
}

.ln-prio-badge.is-low {
  color: var(--ln-muted);
}

.ln-project-badge {
  display: inline-flex;
  align-items: center;
  height: 21px;
  padding: 0 7px;
  border-radius: 2px;
  font-size: 11.5px;
  font-weight: 550;
  line-height: 1;
  white-space: nowrap;
  flex-shrink: 0;
}

.ln-project-badge.is-tone-0 {
  background: var(--ln-pt0-bg);
  color: var(--ln-pt0-fg);
  border: 1px solid var(--ln-pt0-bd);
}

.ln-project-badge.is-tone-1 {
  background: var(--ln-pt1-bg);
  color: var(--ln-pt1-fg);
  border: 1px solid var(--ln-pt1-bd);
}

.ln-project-badge.is-tone-2 {
  background: var(--ln-pt2-bg);
  color: var(--ln-pt2-fg);
  border: 1px solid var(--ln-pt2-bd);
}

.ln-project-badge.is-tone-3 {
  background: var(--ln-pt3-bg);
  color: var(--ln-pt3-fg);
  border: 1px solid var(--ln-pt3-bd);
}

.ln-project-badge.is-tone-4 {
  background: var(--ln-pt4-bg);
  color: var(--ln-pt4-fg);
  border: 1px solid var(--ln-pt4-bd);
}

.ln-project-badge.is-tone-5 {
  background: var(--ln-pt5-bg);
  color: var(--ln-pt5-fg);
  border: 1px solid var(--ln-pt5-bd);
}

.ln-project-badge.is-tone-6 {
  background: var(--ln-pt6-bg);
  color: var(--ln-pt6-fg);
  border: 1px solid var(--ln-pt6-bd);
}

.ln-project-badge.is-tone-7 {
  background: var(--ln-pt7-bg);
  color: var(--ln-pt7-fg);
  border: 1px solid var(--ln-pt7-bd);
}

.ln-project-badge.is-tone-8 {
  background: var(--ln-pt8-bg);
  color: var(--ln-pt8-fg);
  border: 1px solid var(--ln-pt8-bd);
}

.ln-project-badge.is-tone-9 {
  background: var(--ln-pt9-bg);
  color: var(--ln-pt9-fg);
  border: 1px solid var(--ln-pt9-bd);
}

.ln-project-badge.is-tone-10 {
  background: var(--ln-pt10-bg);
  color: var(--ln-pt10-fg);
  border: 1px solid var(--ln-pt10-bd);
}

.ln-project-badge.is-tone-11 {
  background: var(--ln-pt11-bg);
  color: var(--ln-pt11-fg);
  border: 1px solid var(--ln-pt11-bd);
}

.ln-project-badge.is-tone-12 {
  background: var(--ln-pt12-bg);
  color: var(--ln-pt12-fg);
  border: 1px solid var(--ln-pt12-bd);
}

.ln-project-badge.is-tone-13 {
  background: var(--ln-pt13-bg);
  color: var(--ln-pt13-fg);
  border: 1px solid var(--ln-pt13-bd);
}

.ln-project-badge.is-tone-14 {
  background: var(--ln-pt14-bg);
  color: var(--ln-pt14-fg);
  border: 1px solid var(--ln-pt14-bd);
}

.ln-project-badge.is-tone-15 {
  background: var(--ln-pt15-bg);
  color: var(--ln-pt15-fg);
  border: 1px solid var(--ln-pt15-bd);
}

.ln-row-title {
  margin: 0;
  font-size: 14.5px;
  font-weight: 550;
  line-height: 1.45;
  color: var(--ln-ink);
  word-break: break-word;
}

.ln-row.is-done .ln-row-title,
.ln-row.is-archived .ln-row-title {
  color: var(--ln-muted);
}

.ln-row-notes {
  margin: 0;
  font-size: 13px;
  line-height: 1.5;
  color: var(--ln-muted);
  white-space: pre-wrap;
  word-break: break-word;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.ln-row-meta {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.ln-thumb-strip {
  display: flex;
  align-items: center;
  gap: 6px;
}

.ln-thumb-btn {
  position: relative;
  width: 48px;
  height: 48px;
  padding: 0;
  border: 1px solid var(--ln-border-strong);
  border-radius: 2px;
  background: var(--ln-surface-subtle);
  overflow: hidden;
  flex-shrink: 0;
}

.ln-thumb-btn:hover {
  border-color: var(--ln-accent);
}

.ln-thumb-img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  border-radius: 2px;
}

.ln-thumb-more {
  position: absolute;
  inset: 0;
  background: rgba(13, 14, 18, 0.65);
  color: #FFFFFF;
  font-family: var(--wb-font-mono);
  font-size: 12px;
  font-weight: 700;
  display: flex;
  align-items: center;
  justify-content: center;
}

.ln-row-time {
  font-family: var(--wb-font-mono);
  font-size: 11.5px;
  color: var(--ln-muted);
  white-space: nowrap;
}

/* Right Side Project Tag, Quiet Archive / Restore & Detail Panel Action Buttons */
.ln-row-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
  margin-top: -4px;
}

.ln-row-action-btn {
  min-height: 32px;
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: 3px;
  background: transparent;
  color: var(--ln-muted);
  font-size: 12.5px;
  font-weight: 500;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  white-space: nowrap;
  transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
}

.ln-row-action-btn.is-restore {
  border-color: var(--ln-border);
}

.ln-row-action-btn:hover:not(:disabled) {
  background: var(--ln-surface-hover);
  border-color: var(--ln-border-strong);
  color: var(--ln-ink);
}

.ln-row-action-btn:disabled {
  opacity: 0.45;
  cursor: default;
}

.ln-btn {
  min-height: 32px;
  padding: 0 12px;
  border-radius: 3px;
  font-size: 13px;
  font-weight: 550;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  white-space: nowrap;
  transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease, transform 80ms ease;
}

.ln-btn:active:not(:disabled) {
  transform: translateY(1px);
}

.ln-btn:disabled {
  opacity: 0.5;
  cursor: default;
}

.ln-btn-complete {
  border: 1px solid var(--ln-border-strong);
  background: var(--ln-surface-elevated);
  color: var(--ln-ink);
  box-shadow: none;
}

.ln-btn-complete:hover:not(:disabled) {
  background: var(--ln-surface-hover);
  border-color: var(--ln-muted);
}

.ln-btn-archive {
  border: 1px solid var(--ln-border);
  background: transparent;
  color: var(--ln-muted);
  box-shadow: none;
}

.ln-btn-archive:hover:not(:disabled) {
  color: var(--ln-ink);
  background: var(--ln-surface-hover);
  border-color: var(--ln-border-strong);
}

.ln-btn-reopen {
  border: 1px solid var(--ln-border-strong);
  background: var(--ln-surface-elevated);
  color: var(--ln-ink);
}

.ln-btn-reopen:hover:not(:disabled) {
  background: var(--ln-surface-hover);
  border-color: var(--ln-accent);
  color: var(--ln-accent);
}

/* Linear Right Detail Panel */
.ln-detail-backdrop {
  position: fixed;
  inset: 0;
  z-index: 60;
  background: rgba(0, 0, 0, 0.45);
  display: flex;
  justify-content: flex-end;
}

.ln-detail-panel {
  width: min(520px, 100vw);
  height: 100%;
  background: var(--ln-surface);
  color: var(--ln-ink);
  border-left: 1px solid var(--ln-border-strong);
  border-radius: 0;
  box-shadow: var(--ln-panel-shadow);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.ln-detail-head {
  flex-shrink: 0;
  height: 54px;
  padding: 0 20px;
  border-bottom: 1px solid var(--ln-border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.ln-detail-id-row {
  display: flex;
  align-items: center;
  gap: 10px;
}

.ln-detail-status-pill {
  height: 22px;
  padding: 0 8px;
  border-radius: 2px;
  font-size: 11.5px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  border: 1px solid var(--ln-border);
}

.ln-detail-status-pill.is-todo {
  background: var(--ln-accent-soft);
  border-color: rgba(94, 106, 210, 0.35);
  color: var(--ln-accent);
}

.ln-detail-status-pill.is-done {
  background: var(--ln-emerald-soft);
  border-color: rgba(58, 154, 110, 0.35);
  color: var(--ln-emerald);
}

.ln-detail-status-pill.is-archived {
  background: var(--ln-surface-subtle);
  color: var(--ln-muted);
}

.ln-detail-close {
  width: 30px;
  height: 30px;
  padding: 0;
  border: 1px solid var(--ln-border);
  border-radius: 2px;
  background: transparent;
  color: var(--ln-muted);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.ln-detail-close:hover {
  color: var(--ln-ink);
  background: var(--ln-surface-hover);
  border-color: var(--ln-border-strong);
}

.ln-detail-actions {
  flex-shrink: 0;
  padding: 14px 20px;
  border-bottom: 1px solid var(--ln-border);
  background: var(--ln-canvas);
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.ln-detail-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.ln-inspector-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ln-detail-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ln-detail-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--ln-muted);
}

.ln-inspector-input {
  width: 100%;
  height: 38px;
  padding: 0 12px;
  border: 1px solid var(--ln-border);
  border-radius: 3px;
  background: var(--ln-canvas);
  color: var(--ln-ink);
  font-size: 15px;
  font-weight: 600;
  outline: none;
  transition: border-color 120ms ease, background-color 120ms ease;
}

.ln-inspector-input.is-project {
  height: 34px;
  font-size: 13.5px;
  font-weight: 550;
}

.ln-inspector-textarea {
  width: 100%;
  padding: 10px 12px;
  border: 1px solid var(--ln-border);
  border-radius: 3px;
  background: var(--ln-canvas);
  color: var(--ln-ink);
  font-size: 13.5px;
  line-height: 1.6;
  resize: vertical;
  outline: none;
  transition: border-color 120ms ease, background-color 120ms ease;
}

.ln-inspector-input:focus,
.ln-inspector-textarea:focus {
  border-color: var(--ln-accent);
  background: var(--ln-surface);
}

.ln-inspector-prio-group {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 6px;
}

.ln-inspector-prio-btn {
  height: 34px;
  padding: 0 8px;
  border: 1px solid var(--ln-border);
  border-radius: 3px;
  background: var(--ln-canvas);
  color: var(--ln-muted);
  font-size: 12.5px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
}

.ln-inspector-prio-btn:hover:not(.is-active) {
  color: var(--ln-ink);
  background: var(--ln-surface-hover);
  border-color: var(--ln-border-strong);
}

.ln-inspector-prio-btn.is-xhigh.is-active {
  background: var(--ln-urgent-soft);
  border-color: rgba(229, 72, 77, 0.45);
  color: var(--ln-urgent);
}

.ln-inspector-prio-btn.is-high.is-active {
  background: var(--ln-high-soft);
  border-color: rgba(242, 153, 74, 0.45);
  color: var(--ln-high);
}

.ln-inspector-prio-btn.is-medium.is-active {
  background: var(--ln-accent-soft);
  border-color: rgba(94, 106, 210, 0.45);
  color: var(--ln-accent);
}

.ln-inspector-prio-btn.is-low.is-active {
  background: var(--ln-surface-subtle);
  border-color: var(--ln-border-strong);
  color: var(--ln-ink);
}

.ln-inspector-error {
  margin: 0;
  font-size: 12.5px;
  color: var(--ln-urgent);
}

.ln-detail-gallery {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(104px, 1fr));
  gap: 10px;
}

.ln-gallery-btn {
  aspect-ratio: 1;
  padding: 0;
  border: 1px solid var(--ln-border-strong);
  border-radius: 2px;
  background: var(--ln-canvas);
  overflow: hidden;
}

.ln-gallery-btn:hover {
  border-color: var(--ln-accent);
}

.ln-gallery-img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  border-radius: 2px;
}

.ln-detail-meta {
  border: 1px solid var(--ln-border);
  border-radius: 2px;
  background: var(--ln-canvas);
  padding: 4px 14px;
}

.ln-meta-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 0;
  border-bottom: 1px solid var(--ln-border);
  font-size: 12.5px;
}

.ln-meta-row:last-child {
  border-bottom: none;
}

.ln-meta-key {
  color: var(--ln-muted);
}

.ln-meta-val {
  font-family: var(--wb-font-mono);
  font-size: 12px;
  color: var(--ln-ink);
  word-break: break-all;
}

.ln-drawer-enter-active,
.ln-drawer-leave-active {
  transition: opacity 160ms ease;
}

.ln-drawer-enter-active .ln-detail-panel,
.ln-drawer-leave-active .ln-detail-panel {
  transition: transform 190ms cubic-bezier(0.22, 1, 0.36, 1);
}

.ln-drawer-enter-from,
.ln-drawer-leave-to {
  opacity: 0;
}

.ln-drawer-enter-from .ln-detail-panel,
.ln-drawer-leave-to .ln-detail-panel {
  transform: translateX(100%);
}

/* Linear Lightbox Modal */
.ln-lightbox {
  position: fixed;
  inset: 0;
  z-index: 100;
  background: rgba(9, 10, 14, 0.9);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}

.ln-lightbox-arrow {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  z-index: 1;
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  padding: 0;
  border: 1px solid rgba(255, 255, 255, 0.18);
  border-radius: 3px;
  background: rgba(19, 21, 27, 0.8);
  color: #EEEFF2;
}

.ln-lightbox-arrow.is-prev {
  left: clamp(8px, 2vw, 32px);
}

.ln-lightbox-arrow.is-next {
  right: clamp(8px, 2vw, 32px);
}

.ln-lightbox-arrow:hover {
  background: rgba(29, 32, 42, 0.96);
  border-color: rgba(255, 255, 255, 0.36);
}

.ln-lightbox-frame {
  max-width: 92vw;
  max-height: 92vh;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.ln-lightbox-img {
  max-width: 92vw;
  max-height: calc(92vh - 52px);
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 2px;
  object-fit: contain;
}

.ln-lightbox-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  color: #EEEFF2;
  font-size: 13px;
}

.ln-lightbox-name {
  display: flex;
  align-items: center;
  gap: 8px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ln-lightbox-counter {
  font-family: var(--wb-font-mono);
  font-size: 12px;
  color: #8A8F98;
  flex-shrink: 0;
}

.ln-lightbox-actions {
  display: flex;
  gap: 8px;
  flex-shrink: 0;
}

.ln-lightbox-btn {
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 3px;
  background: #13151B;
  color: #EEEFF2;
  text-decoration: none;
  padding: 6px 12px;
  font-size: 12.5px;
  font-weight: 550;
  line-height: 1.4;
}

.ln-lightbox-btn:hover {
  border-color: rgba(255, 255, 255, 0.32);
  background: #1D202A;
}

/* Responsive */
@media (max-width: 720px) {
  .ln-topbar {
    flex-wrap: wrap;
    padding: 10px 14px;
    gap: 10px;
  }

  .ln-topbar-left {
    width: 100%;
    justify-content: space-between;
  }

  .ln-topbar-right {
    width: 100%;
  }

  .ln-search-wrap {
    flex: 1;
    width: auto;
  }

  .ln-filter-bar {
    padding: 8px 14px;
  }

  .ln-scroll-canvas {
    padding: 12px 14px 24px;
  }

  .ln-row {
    flex-direction: row;
    align-items: flex-start;
    gap: 10px;
    padding: 14px;
  }

  .ln-detail-panel {
    border-radius: 0;
  }
}
</style>
