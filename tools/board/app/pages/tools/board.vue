<script setup lang="ts">
useHead({ title: '任务看板 - Workbench' })

type BoardStatus = 'todo' | 'done'
type BoardPriority = 'xhigh' | 'high' | 'medium' | 'low'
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
  notes: string | null
  status: BoardStatus
  priority: BoardPriority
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
  }
}

interface PendingImage {
  localId: string
  file: File
  previewUrl: string
  name: string
}

interface PriorityOption {
  value: BoardPriority
  label: string
}

const MAX_BOARD_ATTACHMENTS = 8
const MAX_BOARD_ATTACHMENT_BYTES = 20 * 1024 * 1024
const ALLOWED_IMAGE_MIME = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp'
])
const ALLOWED_IMAGE_EXT = /\.(png|jpe?g|gif|webp)$/i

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

const isValidPriority = (val: unknown): val is BoardPriority =>
  val === 'xhigh' || val === 'high' || val === 'medium' || val === 'low'

const normalizeItem = (item: BoardItem): BoardItem => ({
  ...item,
  status: item.status === 'done' ? 'done' : 'todo',
  priority: isValidPriority(item.priority) ? item.priority : 'medium',
  attachments: Array.isArray(item.attachments) ? item.attachments : []
})

const sortBoardItems = (list: BoardItem[]): BoardItem[] => {
  return [...list].sort((a, b) => {
    if (a.status !== b.status) {
      return a.status === 'todo' ? -1 : 1
    }
    if (a.status === 'todo') {
      const rankDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]
      if (rankDiff !== 0) return rankDiff
      return Date.parse(a.createdAt) - Date.parse(b.createdAt)
    }
    const aDone = Date.parse(a.completedAt || a.updatedAt)
    const bDone = Date.parse(b.completedAt || b.updatedAt)
    return bDone - aDone
  })
}

const {
  data: boardData,
  pending: isLoading,
  error: fetchError,
  refresh: refreshBoard
} = await useFetch<BoardListResponse>('/api/board/items')

const items = ref<BoardItem[]>([])
const errorMsg = ref<string | null>(null)
const searchQuery = ref('')
const activePriorityFilter = ref<PriorityFilter>('all')

// Quick-add composer state
const newTitle = ref('')
const newNotes = ref('')
const newPriority = ref<BoardPriority>('medium')
const showNotesComposer = ref(false)
const isAdding = ref(false)
const pendingImages = ref<PendingImage[]>([])
const isComposerFileDrop = ref(false)
const composerFileInput = ref<HTMLInputElement | null>(null)

// Completed drawer state
const isDoneDrawerOpen = ref(false)
const doneSearchQuery = ref('')

// Inline edit state
const editingId = ref<string | null>(null)
const editTitle = ref('')
const editNotes = ref('')
const editPriority = ref<BoardPriority>('medium')
const isSavingEdit = ref(false)
const editTitleInput = ref<HTMLInputElement | HTMLInputElement[] | null>(null)
const editFileInput = ref<HTMLInputElement | null>(null)
const editUploadTargetItem = ref<BoardItem | null>(null)

// Lightbox state
const lightboxState = ref<{ images: BoardAttachment[]; index: number } | null>(null)
const lightboxImage = computed(() => {
  if (!lightboxState.value) return null
  return lightboxState.value.images[lightboxState.value.index] ?? null
})

// External image drop & mutation tracking
const fileDropTargetId = ref<string | null>(null)
const mutatingIds = ref<Set<string>>(new Set())
const uploadingCardIds = ref<Set<string>>(new Set())
const deletingAttachmentIds = ref<Set<string>>(new Set())
let localImageSeq = 0

watch(
  boardData,
  (val) => {
    if (!val?.items) return
    items.value = sortBoardItems(val.items.map(normalizeItem))
  },
  { immediate: true }
)

watch(
  fetchError,
  (err) => {
    if (err) {
      errorMsg.value = '加载看板任务失败，请稍后重试'
    }
  },
  { immediate: true }
)

const normalizedQuery = computed(() => searchQuery.value.trim().toLowerCase())

const allTodoItems = computed<BoardItem[]>(() =>
  sortBoardItems(items.value.filter((item) => item.status === 'todo'))
)

const priorityCounts = computed<Record<BoardPriority, number>>(() => {
  const counts: Record<BoardPriority, number> = {
    xhigh: 0,
    high: 0,
    medium: 0,
    low: 0
  }
  for (const item of allTodoItems.value) {
    counts[item.priority] += 1
  }
  return counts
})

const filteredTodoItems = computed<BoardItem[]>(() => {
  const q = normalizedQuery.value
  const pf = activePriorityFilter.value
  return allTodoItems.value.filter((item) => {
    if (pf !== 'all' && item.priority !== pf) return false
    if (q) {
      const inTitle = item.title.toLowerCase().includes(q)
      const inNotes = (item.notes ?? '').toLowerCase().includes(q)
      if (!inTitle && !inNotes) return false
    }
    return true
  })
})

const allDoneItems = computed<BoardItem[]>(() =>
  sortBoardItems(items.value.filter((item) => item.status === 'done'))
)

const filteredDoneItems = computed<BoardItem[]>(() => {
  const q = doneSearchQuery.value.trim().toLowerCase()
  if (!q) return allDoneItems.value
  return allDoneItems.value.filter((item) => {
    const inTitle = item.title.toLowerCase().includes(q)
    const inNotes = (item.notes ?? '').toLowerCase().includes(q)
    return inTitle || inNotes
  })
})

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

const extractErrorMessage = (err: unknown, fallback: string): string => {
  const data = (err as { data?: { statusMessage?: string; message?: string } })?.data
  return data?.statusMessage || data?.message || fallback
}

// Image validation & clipboard extraction helpers
const isSupportedImageFile = (file: File): boolean => {
  if (file.type) {
    return ALLOWED_IMAGE_MIME.has(file.type.toLowerCase())
  }
  return ALLOWED_IMAGE_EXT.test(file.name)
}

const validateImageBatch = (
  incoming: File[],
  existingCount: number
): { valid: File[]; error: string | null } => {
  const valid: File[] = []
  const errors: string[] = []
  let slotsLeft = Math.max(0, MAX_BOARD_ATTACHMENTS - existingCount)

  for (const file of incoming) {
    if (!isSupportedImageFile(file)) {
      errors.push(`仅支持 PNG / JPEG / GIF / WebP 图片（${file.name || '未知文件'}）`)
      continue
    }
    if (file.size > MAX_BOARD_ATTACHMENT_BYTES) {
      errors.push(`图片「${file.name || '未命名'}」超过 20 MB 上限`)
      continue
    }
    if (slotsLeft <= 0) {
      errors.push(`每张任务卡最多附加 ${MAX_BOARD_ATTACHMENTS} 张图片`)
      break
    }
    valid.push(file)
    slotsLeft -= 1
  }

  return {
    valid,
    error: errors[0] ?? null
  }
}

const extractClipboardImageFiles = (clipboardData: DataTransfer | null): File[] => {
  if (!clipboardData) return []
  const fromFiles = Array.from(clipboardData.files ?? []).filter((f) => isSupportedImageFile(f))
  if (fromFiles.length > 0) return fromFiles

  const fromItems: File[] = []
  for (const item of Array.from(clipboardData.items ?? [])) {
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      const f = item.getAsFile()
      if (f) fromItems.push(f)
    }
  }
  return fromItems
}

const hasDraggedFiles = (e: DragEvent): boolean => {
  const types = Array.from(e.dataTransfer?.types ?? [])
  return types.includes('Files')
}

// Composer image management
const addPendingImages = (fileList: FileList | File[]) => {
  const incoming = Array.from(fileList)
  if (incoming.length === 0) return
  const { valid, error } = validateImageBatch(incoming, pendingImages.value.length)
  errorMsg.value = error
  if (valid.length === 0) return

  const added: PendingImage[] = valid.map((file, idx) => ({
    localId: `pimg_${++localImageSeq}_${idx}`,
    file,
    previewUrl: URL.createObjectURL(file),
    name: file.name || `image-${localImageSeq}.png`
  }))
  pendingImages.value = [...pendingImages.value, ...added]
}

const removePendingImage = (localId: string) => {
  const target = pendingImages.value.find((entry) => entry.localId === localId)
  if (target) {
    URL.revokeObjectURL(target.previewUrl)
  }
  pendingImages.value = pendingImages.value.filter((entry) => entry.localId !== localId)
}

const clearPendingImages = () => {
  for (const entry of pendingImages.value) {
    URL.revokeObjectURL(entry.previewUrl)
  }
  pendingImages.value = []
}

const triggerComposerFileInput = () => {
  composerFileInput.value?.click()
}

const onComposerFileSelect = (e: Event) => {
  const input = e.target as HTMLInputElement
  if (input.files && input.files.length > 0) {
    addPendingImages(input.files)
  }
  input.value = ''
}

const onComposerPaste = (e: ClipboardEvent) => {
  const imageFiles = extractClipboardImageFiles(e.clipboardData)
  if (imageFiles.length === 0) return
  e.preventDefault()
  addPendingImages(imageFiles)
}

const onComposerDragOver = (e: DragEvent) => {
  if (!hasDraggedFiles(e)) return
  e.preventDefault()
  e.stopPropagation()
  if (e.dataTransfer) {
    e.dataTransfer.dropEffect = 'copy'
  }
  isComposerFileDrop.value = true
}

const onComposerDragLeave = (e: DragEvent) => {
  const el = e.currentTarget as HTMLElement | null
  const related = e.relatedTarget as Node | null
  if (el && related && el.contains(related)) return
  isComposerFileDrop.value = false
}

const onComposerDrop = (e: DragEvent) => {
  if (!hasDraggedFiles(e)) return
  e.preventDefault()
  e.stopPropagation()
  isComposerFileDrop.value = false
  if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
    addPendingImages(e.dataTransfer.files)
  }
}

const createItem = async () => {
  const title = newTitle.value.trim()
  if (!title || isAdding.value) return
  isAdding.value = true
  errorMsg.value = null

  const notes = newNotes.value.trim() || null
  const priority = newPriority.value
  const attachedFiles = pendingImages.value.map((entry) => entry.file)

  try {
    let res: { item: BoardItem }
    if (attachedFiles.length > 0) {
      const formData = new FormData()
      formData.append('title', title)
      if (notes !== null) {
        formData.append('notes', notes)
      }
      formData.append('priority', priority)
      formData.append('status', 'todo')
      for (const file of attachedFiles) {
        formData.append('files', file)
      }
      res = await $fetch<{ item: BoardItem }>('/api/board/items', {
        method: 'POST',
        body: formData
      })
    } else {
      res = await $fetch<{ item: BoardItem }>('/api/board/items', {
        method: 'POST',
        body: { title, notes, priority, status: 'todo' }
      })
    }

    const created = normalizeItem(res.item)
    items.value = sortBoardItems([created, ...items.value.filter((i) => i.id !== created.id)])
    newTitle.value = ''
    newNotes.value = ''
    showNotesComposer.value = false
    clearPendingImages()
    if (activePriorityFilter.value !== 'all' && activePriorityFilter.value !== created.priority) {
      activePriorityFilter.value = 'all'
    }
    await refreshBoard()
  } catch (err) {
    errorMsg.value = extractErrorMessage(err, '添加任务失败')
  } finally {
    isAdding.value = false
  }
}

const onTitleKeydown = (e: KeyboardEvent) => {
  if (e.isComposing) return
  if (e.key === 'Enter') {
    e.preventDefault()
    void createItem()
  }
}

const onComposerNotesKeydown = (e: KeyboardEvent) => {
  if (e.isComposing) return
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
    e.preventDefault()
    void createItem()
  }
}

// Existing card attachment upload & deletion
const uploadAttachmentsToCard = async (item: BoardItem, fileList: FileList | File[]) => {
  const incoming = Array.from(fileList)
  if (incoming.length === 0) return

  const existingCount = item.attachments?.length ?? 0
  const { valid, error } = validateImageBatch(incoming, existingCount)
  errorMsg.value = error
  if (valid.length === 0) return

  const nextSet = new Set(uploadingCardIds.value)
  nextSet.add(item.id)
  uploadingCardIds.value = nextSet

  try {
    const formData = new FormData()
    for (const file of valid) {
      formData.append('files', file)
    }
    const res = await $fetch<{ item: BoardItem; attachments: BoardAttachment[] }>(
      `/api/board/items/${item.id}/attachments`,
      {
        method: 'POST',
        body: formData
      }
    )
    const updated = normalizeItem(res.item)
    items.value = sortBoardItems(items.value.map((cur) => (cur.id === item.id ? updated : cur)))
  } catch (err) {
    errorMsg.value = extractErrorMessage(err, '上传图片失败')
  } finally {
    const doneSet = new Set(uploadingCardIds.value)
    doneSet.delete(item.id)
    uploadingCardIds.value = doneSet
  }
}

const deleteAttachment = async (item: BoardItem, attachmentId: string) => {
  if (deletingAttachmentIds.value.has(attachmentId)) return

  errorMsg.value = null
  const nextSet = new Set(deletingAttachmentIds.value)
  nextSet.add(attachmentId)
  deletingAttachmentIds.value = nextSet

  const snapshot = items.value.map((cur) => ({
    ...cur,
    attachments: [...cur.attachments]
  }))
  items.value = items.value.map((cur) =>
    cur.id === item.id
      ? { ...cur, attachments: cur.attachments.filter((att) => att.id !== attachmentId) }
      : cur
  )

  try {
    await $fetch<{ ok: boolean; id: string }>(`/api/board/attachments/${attachmentId}`, {
      method: 'DELETE'
    })
  } catch (err) {
    items.value = snapshot
    errorMsg.value = extractErrorMessage(err, '删除图片失败')
  } finally {
    const doneSet = new Set(deletingAttachmentIds.value)
    doneSet.delete(attachmentId)
    deletingAttachmentIds.value = doneSet
  }
}

// Inline edit
const startEdit = async (item: BoardItem) => {
  if (editingId.value === item.id) return
  editingId.value = item.id
  editTitle.value = item.title
  editNotes.value = item.notes ?? ''
  editPriority.value = item.priority
  await nextTick()
  const el = Array.isArray(editTitleInput.value) ? editTitleInput.value[0] : editTitleInput.value
  el?.focus()
  el?.select()
}

const cancelEdit = () => {
  editingId.value = null
  editTitle.value = ''
  editNotes.value = ''
  editPriority.value = 'medium'
}

const saveEdit = async (item: BoardItem) => {
  if (isSavingEdit.value) return
  const title = editTitle.value.trim()
  if (!title) {
    errorMsg.value = '任务标题不能为空'
    return
  }
  const notes = editNotes.value.trim() || null
  const priority = editPriority.value
  if (title === item.title && notes === (item.notes ?? null) && priority === item.priority) {
    cancelEdit()
    return
  }

  isSavingEdit.value = true
  errorMsg.value = null

  try {
    const res = await $fetch<{ item: BoardItem }>(`/api/board/items/${item.id}`, {
      method: 'PATCH',
      body: { title, notes, priority }
    })
    const updated = normalizeItem(res.item)
    items.value = sortBoardItems(items.value.map((cur) => (cur.id === item.id ? updated : cur)))
    cancelEdit()
  } catch (err) {
    errorMsg.value = extractErrorMessage(err, '保存修改失败')
  } finally {
    isSavingEdit.value = false
  }
}

const onEditKeydown = (e: KeyboardEvent, item: BoardItem) => {
  if (e.isComposing) return
  if (e.key === 'Escape') {
    e.preventDefault()
    cancelEdit()
    return
  }
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
    e.preventDefault()
    void saveEdit(item)
  }
}

const onEditPaste = (e: ClipboardEvent, item: BoardItem) => {
  const imageFiles = extractClipboardImageFiles(e.clipboardData)
  if (imageFiles.length === 0) return
  e.preventDefault()
  void uploadAttachmentsToCard(item, imageFiles)
}

const triggerEditFileInput = (item: BoardItem) => {
  if ((item.attachments?.length ?? 0) >= MAX_BOARD_ATTACHMENTS || uploadingCardIds.value.has(item.id)) {
    return
  }
  editUploadTargetItem.value = item
  editFileInput.value?.click()
}

const onEditFileSelect = (e: Event) => {
  const input = e.target as HTMLInputElement
  const target = editUploadTargetItem.value
  editUploadTargetItem.value = null
  if (target && input.files && input.files.length > 0) {
    const current = items.value.find((i) => i.id === target.id) ?? target
    void uploadAttachmentsToCard(current, input.files)
  }
  input.value = ''
}

// 1-click priority switching, status transitions & deletion
const changePriority = async (item: BoardItem, nextPriority: BoardPriority) => {
  if (item.priority === nextPriority || mutatingIds.value.has(item.id)) return

  errorMsg.value = null
  const nextSet = new Set(mutatingIds.value)
  nextSet.add(item.id)
  mutatingIds.value = nextSet

  const snapshot = items.value.map((cur) => ({ ...cur, attachments: [...cur.attachments] }))
  const optimistic: BoardItem = {
    ...item,
    priority: nextPriority,
    updatedAt: new Date().toISOString()
  }
  items.value = sortBoardItems(items.value.map((cur) => (cur.id === item.id ? optimistic : cur)))

  try {
    const res = await $fetch<{ item: BoardItem }>(`/api/board/items/${item.id}`, {
      method: 'PATCH',
      body: { priority: nextPriority }
    })
    const updated = normalizeItem(res.item)
    items.value = sortBoardItems(items.value.map((cur) => (cur.id === updated.id ? updated : cur)))
  } catch (err) {
    items.value = snapshot
    errorMsg.value = extractErrorMessage(err, '更新优先级失败')
  } finally {
    const doneSet = new Set(mutatingIds.value)
    doneSet.delete(item.id)
    mutatingIds.value = doneSet
  }
}

const moveStatus = async (item: BoardItem, targetStatus: BoardStatus) => {
  if (item.status === targetStatus || mutatingIds.value.has(item.id)) return
  if (editingId.value === item.id) cancelEdit()

  errorMsg.value = null
  const nextSet = new Set(mutatingIds.value)
  nextSet.add(item.id)
  mutatingIds.value = nextSet

  const snapshot = items.value.map((cur) => ({ ...cur, attachments: [...cur.attachments] }))
  const nowIso = new Date().toISOString()
  const optimistic: BoardItem = {
    ...item,
    status: targetStatus,
    completedAt: targetStatus === 'done' ? nowIso : null,
    updatedAt: nowIso
  }
  items.value = sortBoardItems(items.value.map((cur) => (cur.id === item.id ? optimistic : cur)))

  try {
    const res = await $fetch<{ item: BoardItem }>(`/api/board/items/${item.id}`, {
      method: 'PATCH',
      body: { status: targetStatus }
    })
    const updated = normalizeItem(res.item)
    items.value = sortBoardItems(items.value.map((cur) => (cur.id === updated.id ? updated : cur)))
    await refreshBoard()
  } catch (err) {
    items.value = snapshot
    errorMsg.value = extractErrorMessage(err, '更新任务状态失败')
  } finally {
    const doneSet = new Set(mutatingIds.value)
    doneSet.delete(item.id)
    mutatingIds.value = doneSet
  }
}

const deleteItem = async (item: BoardItem) => {
  if (mutatingIds.value.has(item.id)) return
  if (editingId.value === item.id) cancelEdit()

  errorMsg.value = null
  const nextSet = new Set(mutatingIds.value)
  nextSet.add(item.id)
  mutatingIds.value = nextSet

  const snapshot = items.value.map((cur) => ({ ...cur, attachments: [...cur.attachments] }))
  items.value = items.value.filter((cur) => cur.id !== item.id)

  try {
    await $fetch<{ ok: boolean; id: string }>(`/api/board/items/${item.id}`, {
      method: 'DELETE'
    })
  } catch (err) {
    items.value = snapshot
    errorMsg.value = extractErrorMessage(err, '删除任务失败')
  } finally {
    const doneSet = new Set(mutatingIds.value)
    doneSet.delete(item.id)
    mutatingIds.value = doneSet
  }
}

// External image file drop onto cards
const onCardFileDragOver = (e: DragEvent, item: BoardItem) => {
  if (!hasDraggedFiles(e)) return
  e.preventDefault()
  e.stopPropagation()
  if (e.dataTransfer) {
    e.dataTransfer.dropEffect = 'copy'
  }
  fileDropTargetId.value = item.id
}

const onCardFileDragLeave = (e: DragEvent, itemId: string) => {
  const cardEl = e.currentTarget as HTMLElement | null
  const related = e.relatedTarget as Node | null
  if (cardEl && related && cardEl.contains(related)) return
  if (fileDropTargetId.value === itemId) {
    fileDropTargetId.value = null
  }
}

const onCardFileDrop = (e: DragEvent, item: BoardItem) => {
  if (!hasDraggedFiles(e)) return
  e.preventDefault()
  e.stopPropagation()
  fileDropTargetId.value = null
  if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
    void uploadAttachmentsToCard(item, e.dataTransfer.files)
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

  if (isDoneDrawerOpen.value && e.key === 'Escape') {
    e.preventDefault()
    isDoneDrawerOpen.value = false
  }
}

onMounted(() => {
  window.addEventListener('keydown', onWindowKeydown)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onWindowKeydown)
  clearPendingImages()
})
</script>

<template>
  <section
    class="bd-viewport"
    @dragover.prevent
    @drop.prevent
  >
    <div class="bd-workspace">
      <!-- Top Header -->
      <header class="bd-topbar">
        <div class="bd-topbar-left">
          <h1>任务看板</h1>
          <span class="bd-active-count">{{ allTodoItems.length }} 项未完成</span>
        </div>

        <div class="bd-topbar-right">
          <div class="bd-search-wrap">
            <svg
              class="bd-search-icon"
              viewBox="0 0 24 24"
              width="14"
              height="14"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="square"
              aria-hidden="true"
            >
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.5-3.5" />
            </svg>
            <input
              v-model="searchQuery"
              type="search"
              class="bd-search-input"
              placeholder="搜索标题或备注..."
              aria-label="搜索看板任务"
              @keydown.esc="searchQuery = ''"
            >
            <button
              v-if="searchQuery"
              type="button"
              class="bd-search-clear"
              aria-label="清空搜索"
              @click="searchQuery = ''"
            >
              ×
            </button>
          </div>

          <button
            type="button"
            class="bd-done-trigger"
            :class="{ 'is-open': isDoneDrawerOpen }"
            :aria-expanded="isDoneDrawerOpen"
            @click="isDoneDrawerOpen = true"
          >
            <span class="bd-done-dot" aria-hidden="true" />
            <span>已完成</span>
            <span class="bd-done-trigger-count">({{ allDoneItems.length }})</span>
          </button>
        </div>
      </header>

      <!-- Quick-add Composer -->
      <form
        class="bd-composer"
        :class="{ 'is-file-drop': isComposerFileDrop }"
        @submit.prevent="createItem"
        @paste="onComposerPaste"
        @dragover="onComposerDragOver"
        @dragleave="onComposerDragLeave"
        @drop="onComposerDrop"
      >
        <div class="bd-composer-row">
          <input
            v-model="newTitle"
            type="text"
            class="bd-title-input"
            placeholder="记下待办事项，Enter 立即添加（支持粘贴或拖入图片）..."
            aria-label="新任务标题"
            @keydown="onTitleKeydown"
          >

          <div class="bd-priority-selector" role="group" aria-label="选择任务优先级">
            <button
              v-for="opt in PRIORITIES"
              :key="opt.value"
              type="button"
              class="bd-prio-opt"
              :class="[`is-${opt.value}`, { 'is-active': newPriority === opt.value }]"
              @click="newPriority = opt.value"
            >
              {{ opt.label }}
            </button>
          </div>

          <button
            type="button"
            class="bd-notes-toggle"
            :class="{ 'is-open': pendingImages.length > 0 }"
            :disabled="pendingImages.length >= MAX_BOARD_ATTACHMENTS"
            @click="triggerComposerFileInput"
          >
            附图{{ pendingImages.length > 0 ? ` (${pendingImages.length})` : '' }}
          </button>

          <button
            type="button"
            class="bd-notes-toggle"
            :class="{ 'is-open': showNotesComposer }"
            :aria-expanded="showNotesComposer"
            @click="showNotesComposer = !showNotesComposer"
          >
            {{ showNotesComposer ? '收起备注' : '+ 备注' }}
          </button>

          <button
            type="submit"
            class="bd-primary-btn"
            :disabled="!newTitle.trim() || isAdding"
          >
            {{ isAdding ? '添加中' : '添加' }}
          </button>
        </div>

        <input
          ref="composerFileInput"
          type="file"
          accept="image/png,image/jpeg,image/gif,image/webp"
          multiple
          hidden
          @change="onComposerFileSelect"
        >

        <div v-if="pendingImages.length > 0" class="bd-pending-strip">
          <div
            v-for="img in pendingImages"
            :key="img.localId"
            class="bd-pending-tile"
          >
            <img :src="img.previewUrl" :alt="img.name" class="bd-pending-img">
            <button
              type="button"
              class="bd-thumb-remove"
              :aria-label="`移除图片 ${img.name}`"
              @click="removePendingImage(img.localId)"
            >
              ×
            </button>
          </div>
        </div>

        <div v-if="showNotesComposer" class="bd-composer-notes-row">
          <textarea
            v-model="newNotes"
            class="bd-notes-textarea"
            rows="2"
            placeholder="补充细节、链接或上下文（可选，Cmd/Ctrl + Enter 提交）"
            aria-label="新任务备注"
            @keydown="onComposerNotesKeydown"
          />
        </div>
      </form>

      <!-- Hidden file input shared by inline edit mode -->
      <input
        ref="editFileInput"
        type="file"
        accept="image/png,image/jpeg,image/gif,image/webp"
        multiple
        hidden
        @change="onEditFileSelect"
      >

      <!-- Error Banner -->
      <div v-if="errorMsg" class="bd-error-banner" role="alert">
        <span>{{ errorMsg }}</span>
        <button
          type="button"
          class="bd-error-dismiss"
          aria-label="关闭错误提示"
          @click="errorMsg = null"
        >
          关闭
        </button>
      </div>

      <!-- Priority Filter Strip -->
      <div class="bd-filter-strip" role="tablist" aria-label="按优先级筛选">
        <button
          type="button"
          role="tab"
          :aria-selected="activePriorityFilter === 'all'"
          class="bd-filter-tab"
          :class="{ 'is-active': activePriorityFilter === 'all' }"
          @click="activePriorityFilter = 'all'"
        >
          <span>全部</span>
          <span class="bd-filter-count">{{ allTodoItems.length }}</span>
        </button>

        <button
          v-for="opt in PRIORITIES"
          :key="opt.value"
          type="button"
          role="tab"
          :aria-selected="activePriorityFilter === opt.value"
          class="bd-filter-tab"
          :class="[`is-${opt.value}`, { 'is-active': activePriorityFilter === opt.value }]"
          @click="activePriorityFilter = opt.value"
        >
          <span>{{ opt.label }}</span>
          <span class="bd-filter-count">{{ priorityCounts[opt.value] }}</span>
        </button>
      </div>

      <!-- Single Focused Active Task List -->
      <div class="bd-list-scroll">
        <div v-if="isLoading && items.length === 0" class="bd-empty-state">
          正在加载任务看板...
        </div>

        <div v-else-if="filteredTodoItems.length === 0" class="bd-empty-state">
          <p class="bd-empty-title">
            {{
              normalizedQuery || activePriorityFilter !== 'all'
                ? '没有匹配的未完成任务'
                : '当前没有未完成任务'
            }}
          </p>
          <p class="bd-empty-desc">
            {{
              normalizedQuery || activePriorityFilter !== 'all'
                ? '可清空搜索词或切换回「全部」查看所有待办事项。'
                : '在上方输入事项并选择优先级（默认「中」），按 Enter 即可加入清单。'
            }}
          </p>
        </div>

        <div v-else class="bd-list">
          <article
            v-for="item in filteredTodoItems"
            :key="item.id"
            class="bd-card"
            :class="[
              `is-p-${item.priority}`,
              {
                'is-editing': editingId === item.id,
                'is-file-drop': fileDropTargetId === item.id
              }
            ]"
            @dragover="onCardFileDragOver($event, item)"
            @dragleave="onCardFileDragLeave($event, item.id)"
            @drop="onCardFileDrop($event, item)"
          >
            <!-- Inline Edit Mode -->
            <div v-if="editingId === item.id" class="bd-edit-box">
              <div class="bd-edit-top">
                <input
                  ref="editTitleInput"
                  v-model="editTitle"
                  type="text"
                  class="bd-edit-title"
                  placeholder="任务标题"
                  aria-label="编辑任务标题"
                  @keydown="onEditKeydown($event, item)"
                  @paste="onEditPaste($event, item)"
                >

                <div class="bd-priority-selector" role="group" aria-label="编辑优先级">
                  <button
                    v-for="opt in PRIORITIES"
                    :key="opt.value"
                    type="button"
                    class="bd-prio-opt"
                    :class="[`is-${opt.value}`, { 'is-active': editPriority === opt.value }]"
                    @click="editPriority = opt.value"
                  >
                    {{ opt.label }}
                  </button>
                </div>
              </div>

              <textarea
                v-model="editNotes"
                class="bd-edit-notes"
                rows="3"
                placeholder="备注（可选，支持 Cmd/Ctrl + V 粘贴图片）"
                aria-label="编辑任务备注"
                @keydown="onEditKeydown($event, item)"
                @paste="onEditPaste($event, item)"
              />

              <div v-if="item.attachments.length > 0" class="bd-edit-thumbs">
                <div
                  v-for="(att, attIdx) in item.attachments"
                  :key="att.id"
                  class="bd-edit-thumb-tile"
                >
                  <button
                    type="button"
                    class="bd-thumb-open"
                    :aria-label="`查看大图 ${att.originalName}`"
                    @click="openLightbox(item.attachments, attIdx)"
                  >
                    <img :src="att.url" :alt="att.originalName" class="bd-thumb-img">
                  </button>
                  <button
                    type="button"
                    class="bd-thumb-remove"
                    :disabled="deletingAttachmentIds.has(att.id)"
                    :aria-label="`删除图片 ${att.originalName}`"
                    @click="deleteAttachment(item, att.id)"
                  >
                    ×
                  </button>
                </div>
              </div>

              <div class="bd-edit-actions">
                <div class="bd-edit-left">
                  <button
                    type="button"
                    class="bd-act-btn"
                    :disabled="item.attachments.length >= MAX_BOARD_ATTACHMENTS || uploadingCardIds.has(item.id)"
                    @click="triggerEditFileInput(item)"
                  >
                    {{ uploadingCardIds.has(item.id) ? '上传中...' : '添加图片' }}
                  </button>
                  <span class="bd-edit-hint">Cmd/Ctrl+Enter · Esc</span>
                </div>
                <div class="bd-edit-btns">
                  <button
                    type="button"
                    class="bd-act-btn"
                    :disabled="isSavingEdit"
                    @click="cancelEdit"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    class="bd-act-btn is-primary"
                    :disabled="!editTitle.trim() || isSavingEdit"
                    @click="saveEdit(item)"
                  >
                    {{ isSavingEdit ? '保存中' : '保存' }}
                  </button>
                </div>
              </div>
            </div>

            <!-- Display Mode -->
            <template v-else>
              <div
                class="bd-card-body"
                role="button"
                tabindex="0"
                title="点击编辑标题、备注与图片"
                @click="startEdit(item)"
                @keydown.enter.self.prevent="startEdit(item)"
              >
                <div class="bd-card-head">
                  <div class="bd-card-title-wrap">
                    <span class="bd-prio-tag" :class="`is-${item.priority}`">
                      {{ PRIORITY_LABEL[item.priority] }}
                    </span>
                    <p class="bd-card-title">{{ item.title }}</p>
                  </div>

                  <time
                    class="bd-card-date"
                    :datetime="item.createdAt"
                    :title="`创建于 ${formatFullTimestamp(item.createdAt)}`"
                  >
                    {{ formatShortTimestamp(item.createdAt) }}
                  </time>
                </div>

                <p v-if="item.notes" class="bd-card-notes">{{ item.notes }}</p>

                <div v-if="item.attachments.length > 0" class="bd-card-thumbs">
                  <button
                    v-for="(att, idx) in item.attachments.slice(0, 3)"
                    :key="att.id"
                    type="button"
                    class="bd-card-thumb-btn"
                    :aria-label="`查看图片 ${att.originalName}`"
                    @click.stop="openLightbox(item.attachments, idx)"
                    @keydown.enter.stop.prevent="openLightbox(item.attachments, idx)"
                  >
                    <img
                      :src="att.url"
                      :alt="att.originalName"
                      class="bd-card-thumb-img"
                      loading="lazy"
                    >
                    <span
                      v-if="idx === 2 && item.attachments.length > 3"
                      class="bd-card-thumb-more"
                    >
                      +{{ item.attachments.length - 3 }}
                    </span>
                  </button>
                </div>
              </div>

              <footer class="bd-card-foot">
                <div class="bd-card-foot-left">
                  <div
                    class="bd-inline-prio-group"
                    role="group"
                    aria-label="快速切换优先级"
                    @click.stop
                  >
                    <button
                      v-for="opt in PRIORITIES"
                      :key="opt.value"
                      type="button"
                      class="bd-inline-prio-btn"
                      :class="[`is-${opt.value}`, { 'is-current': item.priority === opt.value }]"
                      :disabled="mutatingIds.has(item.id)"
                      :aria-pressed="item.priority === opt.value"
                      @click.stop="changePriority(item, opt.value)"
                    >
                      {{ opt.label }}
                    </button>
                  </div>

                  <span v-if="uploadingCardIds.has(item.id)" class="bd-card-uploading">
                    上传图片中...
                  </span>
                </div>

                <div class="bd-card-actions">
                  <button
                    type="button"
                    class="bd-act-btn is-complete"
                    :disabled="mutatingIds.has(item.id)"
                    @click.stop="moveStatus(item, 'done')"
                  >
                    完成
                  </button>
                  <button
                    type="button"
                    class="bd-act-btn is-danger"
                    :disabled="mutatingIds.has(item.id)"
                    @click.stop="deleteItem(item)"
                  >
                    删除
                  </button>
                </div>
              </footer>
            </template>
          </article>
        </div>
      </div>
    </div>

    <!-- Completed Drawer -->
    <Teleport to="body">
      <Transition name="bd-drawer">
        <div
          v-if="isDoneDrawerOpen"
          class="bd-drawer-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="已完成任务"
          @click.self="isDoneDrawerOpen = false"
        >
          <aside class="bd-drawer-panel">
            <header class="bd-drawer-head">
              <div class="bd-drawer-title-group">
                <h2 class="bd-drawer-title">已完成</h2>
                <span class="bd-filter-count">{{ allDoneItems.length }}</span>
              </div>
              <button
                type="button"
                class="bd-act-btn"
                aria-label="关闭已完成抽屉"
                @click="isDoneDrawerOpen = false"
              >
                关闭
              </button>
            </header>

            <div class="bd-drawer-search">
              <div class="bd-search-wrap bd-drawer-search-wrap">
                <svg
                  class="bd-search-icon"
                  viewBox="0 0 24 24"
                  width="14"
                  height="14"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="square"
                  aria-hidden="true"
                >
                  <circle cx="11" cy="11" r="7" />
                  <path d="m20 20-3.5-3.5" />
                </svg>
                <input
                  v-model="doneSearchQuery"
                  type="search"
                  class="bd-search-input"
                  placeholder="筛选已完成任务..."
                  aria-label="搜索已完成任务"
                  @keydown.esc.stop="doneSearchQuery ? (doneSearchQuery = '') : (isDoneDrawerOpen = false)"
                >
                <button
                  v-if="doneSearchQuery"
                  type="button"
                  class="bd-search-clear"
                  aria-label="清空已完成搜索"
                  @click="doneSearchQuery = ''"
                >
                  ×
                </button>
              </div>
            </div>

            <div class="bd-drawer-body">
              <div v-if="filteredDoneItems.length === 0" class="bd-drawer-empty">
                {{ doneSearchQuery.trim() ? '没有匹配的已完成任务' : '暂无已完成事项' }}
              </div>

              <article
                v-for="item in filteredDoneItems"
                :key="item.id"
                class="bd-done-card"
              >
                <div class="bd-done-card-body">
                  <div class="bd-done-card-head">
                    <span class="bd-prio-tag" :class="`is-${item.priority}`">
                      {{ PRIORITY_LABEL[item.priority] }}
                    </span>
                    <p class="bd-done-card-title">{{ item.title }}</p>
                  </div>
                  <p v-if="item.notes" class="bd-card-notes">{{ item.notes }}</p>

                  <div v-if="item.attachments.length > 0" class="bd-card-thumbs">
                    <button
                      v-for="(att, idx) in item.attachments.slice(0, 3)"
                      :key="att.id"
                      type="button"
                      class="bd-card-thumb-btn"
                      :aria-label="`查看图片 ${att.originalName}`"
                      @click.stop="openLightbox(item.attachments, idx)"
                    >
                      <img
                        :src="att.url"
                        :alt="att.originalName"
                        class="bd-card-thumb-img"
                        loading="lazy"
                      >
                      <span
                        v-if="idx === 2 && item.attachments.length > 3"
                        class="bd-card-thumb-more"
                      >
                        +{{ item.attachments.length - 3 }}
                      </span>
                    </button>
                  </div>
                </div>

                <footer class="bd-card-foot">
                  <time
                    class="bd-card-date"
                    :datetime="item.completedAt || item.updatedAt"
                    :title="`完成于 ${formatFullTimestamp(item.completedAt || item.updatedAt)}`"
                  >
                    {{ formatShortTimestamp(item.completedAt || item.updatedAt) }}
                  </time>

                  <div class="bd-card-actions">
                    <button
                      type="button"
                      class="bd-act-btn is-promote"
                      :disabled="mutatingIds.has(item.id)"
                      @click="moveStatus(item, 'todo')"
                    >
                      重开
                    </button>
                    <button
                      type="button"
                      class="bd-act-btn is-danger"
                      :disabled="mutatingIds.has(item.id)"
                      @click="deleteItem(item)"
                    >
                      删除
                    </button>
                  </div>
                </footer>
              </article>
            </div>
          </aside>
        </div>
      </Transition>
    </Teleport>

    <!-- Sharp Lightbox Modal -->
    <Teleport to="body">
      <div
        v-if="lightboxImage && lightboxState"
        class="bd-lightbox"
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
            class="bd-lightbox-arrow"
            :class="direction < 0 ? 'is-prev' : 'is-next'"
            :aria-label="direction < 0 ? '上一张' : '下一张'"
            @click="stepLightbox(direction)"
          >
            <svg
              width="22"
              height="22"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="square"
              aria-hidden="true"
            >
              <path :d="direction < 0 ? 'M15 5l-7 7 7 7' : 'M9 5l7 7-7 7'" />
            </svg>
          </button>
        </template>

        <div class="bd-lightbox-frame">
          <img
            :src="lightboxImage.url"
            :alt="lightboxImage.originalName"
            class="bd-lightbox-img"
          >
          <div class="bd-lightbox-bar">
            <span class="bd-lightbox-name" aria-live="polite">
              <span class="bd-lightbox-counter">
                {{ lightboxState.index + 1 }} / {{ lightboxState.images.length }}
              </span>
              {{ lightboxImage.originalName }}
            </span>
            <div class="bd-lightbox-actions">
              <a
                :href="lightboxImage.url"
                :download="lightboxImage.originalName"
                class="bd-lightbox-btn"
              >
                下载原图
              </a>
              <button
                type="button"
                class="bd-lightbox-btn"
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

<style scoped>
.bd-viewport,
.bd-drawer-backdrop {
  --bd-p-xhigh: #D93025;
  --bd-p-high: #C85A17;
  --bd-p-low: #64748B;
  --bd-done-bar: #1E6F5C;
}

:global(:root[data-theme='dark']) .bd-viewport,
:global(:root[data-theme='dark']) .bd-drawer-backdrop {
  --bd-p-xhigh: #F4212E;
  --bd-p-high: #E87A3E;
  --bd-p-low: #8B98A5;
  --bd-done-bar: #38B28E;
}

.bd-viewport {
  flex: 1;
  min-height: 0;
  width: 100%;
  display: flex;
  justify-content: center;
  overflow: hidden;
  background: var(--wb-surface);
}

.bd-workspace {
  width: 100%;
  max-width: 920px;
  height: 100%;
  min-height: 0;
  border-left: 1px solid var(--wb-border);
  border-right: 1px solid var(--wb-border);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--wb-surface);
}

/* Top Header */
.bd-topbar {
  flex-shrink: 0;
  min-height: 54px;
  padding: 8px 18px;
  border-bottom: 1px solid var(--wb-border);
  background: var(--wb-surface);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}

.bd-topbar-left {
  display: flex;
  align-items: baseline;
  gap: 12px;
  min-width: 0;
}

.bd-topbar-left h1 {
  margin: 0;
  font-size: 17px;
  font-weight: 700;
  letter-spacing: -0.01em;
  white-space: nowrap;
}

.bd-active-count {
  font-family: var(--wb-font-mono);
  font-size: 12px;
  color: var(--wb-muted);
  white-space: nowrap;
}

.bd-topbar-right {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.bd-search-wrap {
  position: relative;
  width: 240px;
  max-width: 100%;
  display: flex;
  align-items: center;
}

.bd-search-icon {
  position: absolute;
  left: 10px;
  color: var(--wb-muted);
  pointer-events: none;
}

.bd-search-input {
  width: 100%;
  height: 32px;
  padding: 0 28px 0 30px;
  border: 1px solid var(--wb-border);
  border-radius: 0;
  background: var(--wb-surface-subtle);
  font-size: 13px;
  outline: none;
}

.bd-search-input:focus {
  border-color: var(--wb-accent);
  background: var(--wb-surface);
}

.bd-search-input::-webkit-search-cancel-button {
  -webkit-appearance: none;
}

.bd-search-clear {
  position: absolute;
  right: 4px;
  width: 24px;
  height: 24px;
  padding: 0;
  border: none;
  border-radius: 0;
  background: transparent;
  color: var(--wb-muted);
  font-size: 16px;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.bd-search-clear:hover {
  color: var(--wb-ink);
}

.bd-done-trigger {
  height: 32px;
  padding: 0 11px;
  border: 1px solid var(--wb-border);
  border-radius: 0;
  background: var(--wb-surface);
  color: var(--wb-ink);
  font-size: 12.5px;
  font-weight: 600;
  white-space: nowrap;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.bd-done-trigger:hover,
.bd-done-trigger.is-open {
  background: var(--wb-surface-subtle);
  border-color: var(--wb-border-strong);
}

.bd-done-dot {
  width: 7px;
  height: 7px;
  background: var(--bd-done-bar);
  flex-shrink: 0;
}

.bd-done-trigger-count {
  font-family: var(--wb-font-mono);
  font-size: 12px;
  color: var(--wb-muted);
}

/* Composer */
.bd-composer {
  flex-shrink: 0;
  padding: 12px 18px;
  border-bottom: 1px solid var(--wb-border);
  background: var(--wb-surface-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
  transition: background-color 100ms ease, box-shadow 100ms ease;
}

.bd-composer.is-file-drop {
  background: var(--wb-accent-soft);
  box-shadow: inset 0 0 0 1px var(--wb-accent);
}

.bd-composer-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.bd-title-input {
  flex: 1;
  min-width: 0;
  height: 36px;
  padding: 0 12px;
  border: 1px solid var(--wb-border);
  border-radius: 0;
  background: var(--wb-surface);
  font-size: 14px;
  outline: none;
}

.bd-title-input:focus {
  border-color: var(--wb-accent);
}

.bd-priority-selector {
  display: flex;
  flex-shrink: 0;
  border: 1px solid var(--wb-border);
  background: var(--wb-surface);
}

.bd-prio-opt {
  height: 34px;
  padding: 0 9px;
  border: none;
  border-radius: 0;
  background: transparent;
  color: var(--wb-muted);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}

.bd-prio-opt + .bd-prio-opt {
  border-left: 1px solid var(--wb-border);
}

.bd-prio-opt:hover:not(.is-active) {
  background: var(--wb-hover);
  color: var(--wb-ink);
}

.bd-prio-opt.is-xhigh.is-active {
  background: var(--bd-p-xhigh);
  color: #FFFFFF;
}

.bd-prio-opt.is-high.is-active {
  background: var(--bd-p-high);
  color: #FFFFFF;
}

.bd-prio-opt.is-medium.is-active {
  background: var(--wb-btn-primary-bg);
  color: var(--wb-btn-primary-fg);
}

.bd-prio-opt.is-low.is-active {
  background: var(--bd-p-low);
  color: #FFFFFF;
}

.bd-notes-toggle {
  height: 36px;
  padding: 0 11px;
  border: 1px solid var(--wb-border);
  border-radius: 0;
  background: var(--wb-surface);
  color: var(--wb-muted);
  font-size: 12.5px;
  font-weight: 600;
  white-space: nowrap;
  flex-shrink: 0;
}

.bd-notes-toggle:hover:not(:disabled),
.bd-notes-toggle.is-open {
  color: var(--wb-ink);
  border-color: var(--wb-border-strong);
}

.bd-notes-toggle:disabled {
  opacity: 0.45;
  cursor: default;
}

.bd-primary-btn {
  height: 36px;
  padding: 0 18px;
  border: none;
  border-radius: 0;
  background: var(--wb-btn-primary-bg);
  color: var(--wb-btn-primary-fg);
  font-size: 13.5px;
  font-weight: 700;
  white-space: nowrap;
  flex-shrink: 0;
}

.bd-primary-btn:hover:not(:disabled) {
  background: var(--wb-btn-primary-hover);
}

.bd-primary-btn:disabled {
  opacity: 0.4;
  cursor: default;
}

.bd-pending-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.bd-pending-tile {
  position: relative;
  width: 48px;
  height: 48px;
  border: 1px solid var(--wb-border);
  border-radius: 0;
  background: var(--wb-surface);
  overflow: hidden;
  flex-shrink: 0;
}

.bd-pending-img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  border-radius: 0;
}

.bd-thumb-remove {
  position: absolute;
  top: 0;
  right: 0;
  width: 18px;
  height: 18px;
  padding: 0;
  border: none;
  border-left: 1px solid var(--wb-border);
  border-bottom: 1px solid var(--wb-border);
  border-radius: 0;
  background: rgba(0, 0, 0, 0.72);
  color: #FFFFFF;
  font-size: 13px;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.bd-thumb-remove:hover:not(:disabled) {
  background: var(--wb-danger);
}

.bd-thumb-remove:disabled {
  opacity: 0.5;
  cursor: default;
}

.bd-composer-notes-row {
  display: flex;
}

.bd-notes-textarea {
  width: 100%;
  padding: 8px 12px;
  border: 1px solid var(--wb-border);
  border-radius: 0;
  background: var(--wb-surface);
  font-size: 13px;
  line-height: 1.5;
  resize: vertical;
  outline: none;
}

.bd-notes-textarea:focus {
  border-color: var(--wb-accent);
}

/* Error Banner */
.bd-error-banner {
  flex-shrink: 0;
  padding: 8px 18px;
  border-bottom: 1px solid var(--wb-danger-border);
  background: var(--wb-surface-subtle);
  color: var(--wb-danger);
  font-size: 13px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.bd-error-dismiss {
  height: 24px;
  padding: 0 8px;
  border: 1px solid var(--wb-danger-border);
  border-radius: 0;
  background: transparent;
  color: var(--wb-danger);
  font-size: 12px;
  font-weight: 600;
}

/* Priority Filter Strip */
.bd-filter-strip {
  flex-shrink: 0;
  display: flex;
  border-bottom: 1px solid var(--wb-border);
  background: var(--wb-surface);
  overflow-x: auto;
}

.bd-filter-tab {
  height: 36px;
  padding: 0 14px;
  border: none;
  border-radius: 0;
  background: transparent;
  color: var(--wb-muted);
  font-size: 12.5px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
  flex-shrink: 0;
}

.bd-filter-tab + .bd-filter-tab {
  border-left: 1px solid var(--wb-border);
}

.bd-filter-tab:hover {
  background: var(--wb-hover);
  color: var(--wb-ink);
}

.bd-filter-tab.is-active {
  background: var(--wb-surface-subtle);
  color: var(--wb-ink);
  box-shadow: inset 0 -2px 0 var(--wb-ink);
}

.bd-filter-tab.is-xhigh.is-active {
  color: var(--bd-p-xhigh);
  box-shadow: inset 0 -2px 0 var(--bd-p-xhigh);
}

.bd-filter-tab.is-high.is-active {
  color: var(--bd-p-high);
  box-shadow: inset 0 -2px 0 var(--bd-p-high);
}

.bd-filter-tab.is-low.is-active {
  color: var(--bd-p-low);
  box-shadow: inset 0 -2px 0 var(--bd-p-low);
}

.bd-filter-count {
  font-family: var(--wb-font-mono);
  font-size: 11.5px;
  color: var(--wb-muted);
}

/* Active Task List */
.bd-list-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 14px 18px 24px;
}

.bd-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.bd-empty-state {
  padding: 56px 24px;
  text-align: center;
  color: var(--wb-muted);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}

.bd-empty-title {
  margin: 0;
  font-size: 15.5px;
  font-weight: 650;
  color: var(--wb-ink);
}

.bd-empty-desc {
  margin: 0;
  max-width: 48ch;
  font-size: 13px;
  line-height: 1.65;
}

/* Cards */
.bd-card {
  position: relative;
  border: 1px solid var(--wb-border);
  border-radius: 0;
  background: var(--wb-surface);
  padding: 12px 14px 10px;
  display: flex;
  flex-direction: column;
  gap: 9px;
  transition: border-color 100ms ease, background-color 100ms ease;
}

.bd-card.is-p-xhigh {
  border-left: 3px solid var(--bd-p-xhigh);
}

.bd-card.is-p-high {
  border-left: 3px solid var(--bd-p-high);
}

.bd-card:hover {
  border-color: var(--wb-border-strong);
  background: var(--wb-surface-subtle);
}

.bd-card.is-p-xhigh:hover {
  border-left-color: var(--bd-p-xhigh);
}

.bd-card.is-p-high:hover {
  border-left-color: var(--bd-p-high);
}

.bd-card.is-editing {
  border-color: var(--wb-accent);
  background: var(--wb-surface);
}

.bd-card.is-file-drop {
  border-color: var(--wb-accent);
  box-shadow: inset 0 0 0 1px var(--wb-accent);
  background: var(--wb-accent-soft);
}

.bd-card-body {
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 6px;
  outline: none;
}

.bd-card-body:focus-visible {
  outline: 2px solid var(--wb-accent);
  outline-offset: 2px;
}

.bd-card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.bd-card-title-wrap {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  flex: 1;
}

/* Priority Tags (0px radius) */
.bd-prio-tag {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 6px;
  border-radius: 0;
  font-size: 11px;
  font-weight: 700;
  line-height: 1;
  white-space: nowrap;
  flex-shrink: 0;
  border: 1px solid transparent;
}

.bd-prio-tag.is-xhigh {
  background: var(--bd-p-xhigh);
  border-color: var(--bd-p-xhigh);
  color: #FFFFFF;
}

.bd-prio-tag.is-high {
  background: var(--bd-p-high);
  border-color: var(--bd-p-high);
  color: #FFFFFF;
}

.bd-prio-tag.is-medium {
  background: var(--wb-surface-subtle);
  border-color: var(--wb-border-strong);
  color: var(--wb-ink);
}

.bd-prio-tag.is-low {
  background: transparent;
  border-color: var(--bd-p-low);
  color: var(--bd-p-low);
}

.bd-card-title {
  margin: 0;
  font-size: 14.5px;
  font-weight: 600;
  line-height: 1.45;
  color: var(--wb-ink);
  word-break: break-word;
}

.bd-card-notes {
  margin: 0;
  font-size: 13px;
  line-height: 1.55;
  color: var(--wb-muted);
  white-space: pre-wrap;
  word-break: break-word;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

/* Card Thumbnail Strip */
.bd-card-thumbs {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 2px;
}

.bd-card-thumb-btn {
  position: relative;
  width: 56px;
  height: 56px;
  padding: 0;
  border: 1px solid var(--wb-border);
  border-radius: 0;
  background: var(--wb-surface-subtle);
  overflow: hidden;
  flex-shrink: 0;
}

.bd-card-thumb-btn:hover {
  border-color: var(--wb-border-strong);
}

.bd-card-thumb-img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  border-radius: 0;
}

.bd-card-thumb-more {
  position: absolute;
  inset: 0;
  background: rgba(0, 0, 0, 0.58);
  color: #FFFFFF;
  font-family: var(--wb-font-mono);
  font-size: 13px;
  font-weight: 700;
  display: flex;
  align-items: center;
  justify-content: center;
}

.bd-card-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-top: 2px;
  flex-wrap: wrap;
}

.bd-card-foot-left {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.bd-inline-prio-group {
  display: inline-flex;
  border: 1px solid var(--wb-border);
  background: var(--wb-surface);
}

.bd-inline-prio-btn {
  height: 22px;
  padding: 0 7px;
  border: none;
  border-radius: 0;
  background: transparent;
  color: var(--wb-muted);
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
}

.bd-inline-prio-btn + .bd-inline-prio-btn {
  border-left: 1px solid var(--wb-border);
}

.bd-inline-prio-btn:hover:not(:disabled):not(.is-current) {
  background: var(--wb-hover);
  color: var(--wb-ink);
}

.bd-inline-prio-btn.is-xhigh.is-current {
  background: var(--bd-p-xhigh);
  color: #FFFFFF;
}

.bd-inline-prio-btn.is-high.is-current {
  background: var(--bd-p-high);
  color: #FFFFFF;
}

.bd-inline-prio-btn.is-medium.is-current {
  background: var(--wb-btn-primary-bg);
  color: var(--wb-btn-primary-fg);
}

.bd-inline-prio-btn.is-low.is-current {
  background: var(--bd-p-low);
  color: #FFFFFF;
}

.bd-inline-prio-btn:disabled {
  opacity: 0.55;
  cursor: default;
}

.bd-card-date {
  font-family: var(--wb-font-mono);
  font-size: 11.5px;
  color: var(--wb-muted);
  white-space: nowrap;
  flex-shrink: 0;
  padding-top: 2px;
}

.bd-card-uploading {
  font-family: var(--wb-font-mono);
  font-size: 11px;
  color: var(--wb-accent);
  white-space: nowrap;
}

.bd-card-actions {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
  justify-content: flex-end;
}

.bd-act-btn {
  height: 24px;
  padding: 0 8px;
  border: 1px solid var(--wb-border);
  border-radius: 0;
  background: var(--wb-surface);
  color: var(--wb-muted);
  font-size: 11.5px;
  font-weight: 600;
  white-space: nowrap;
}

.bd-act-btn:hover:not(:disabled) {
  color: var(--wb-ink);
  border-color: var(--wb-border-strong);
  background: var(--wb-hover);
}

.bd-act-btn:disabled {
  opacity: 0.45;
  cursor: default;
}

.bd-act-btn.is-complete:hover:not(:disabled) {
  color: var(--bd-done-bar);
  border-color: var(--bd-done-bar);
}

.bd-act-btn.is-promote:hover:not(:disabled) {
  color: var(--bd-p-high);
  border-color: var(--bd-p-high);
}

.bd-act-btn.is-danger:hover:not(:disabled) {
  color: var(--wb-danger);
  border-color: var(--wb-danger-border);
}

.bd-act-btn.is-primary {
  border-color: var(--wb-btn-primary-bg);
  background: var(--wb-btn-primary-bg);
  color: var(--wb-btn-primary-fg);
}

.bd-act-btn.is-primary:hover:not(:disabled) {
  background: var(--wb-btn-primary-hover);
  color: var(--wb-btn-primary-fg);
  border-color: var(--wb-btn-primary-hover);
}

/* Inline Edit */
.bd-edit-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.bd-edit-top {
  display: flex;
  align-items: center;
  gap: 8px;
}

.bd-edit-title {
  flex: 1;
  min-width: 0;
  height: 34px;
  padding: 0 9px;
  border: 1px solid var(--wb-border);
  border-radius: 0;
  background: var(--wb-surface-subtle);
  font-size: 14px;
  font-weight: 600;
  outline: none;
}

.bd-edit-notes {
  width: 100%;
  padding: 7px 9px;
  border: 1px solid var(--wb-border);
  border-radius: 0;
  background: var(--wb-surface-subtle);
  font-size: 13px;
  line-height: 1.5;
  resize: vertical;
  outline: none;
}

.bd-edit-title:focus,
.bd-edit-notes:focus {
  border-color: var(--wb-accent);
  background: var(--wb-surface);
}

.bd-edit-thumbs {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.bd-edit-thumb-tile {
  position: relative;
  width: 56px;
  height: 56px;
  border: 1px solid var(--wb-border);
  border-radius: 0;
  background: var(--wb-surface-subtle);
  overflow: hidden;
  flex-shrink: 0;
}

.bd-thumb-open {
  display: block;
  width: 100%;
  height: 100%;
  padding: 0;
  border: none;
  border-radius: 0;
  background: transparent;
}

.bd-thumb-img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  border-radius: 0;
}

.bd-edit-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.bd-edit-left {
  display: flex;
  align-items: center;
  gap: 8px;
}

.bd-edit-hint {
  font-family: var(--wb-font-mono);
  font-size: 11px;
  color: var(--wb-muted);
}

.bd-edit-btns {
  display: flex;
  align-items: center;
  gap: 6px;
}

/* Completed Drawer */
.bd-drawer-backdrop {
  position: fixed;
  inset: 0;
  z-index: 60;
  background: rgba(0, 0, 0, 0.42);
  display: flex;
  justify-content: flex-end;
}

.bd-drawer-panel {
  width: min(480px, 100vw);
  height: 100%;
  background: var(--wb-surface);
  border-left: 1px solid var(--wb-border);
  border-top: 3px solid var(--wb-timer-accent);
  border-radius: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.bd-drawer-head {
  flex-shrink: 0;
  height: 51px;
  padding: 0 16px;
  border-bottom: 1px solid var(--wb-border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.bd-drawer-title-group {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.bd-drawer-title {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  color: var(--wb-ink);
}

.bd-drawer-search {
  flex-shrink: 0;
  padding: 10px 16px;
  border-bottom: 1px solid var(--wb-border);
  background: var(--wb-surface-subtle);
}

.bd-drawer-search-wrap {
  width: 100%;
}

.bd-drawer-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 12px 16px 20px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.bd-drawer-empty {
  padding: 36px 16px;
  border: 1px dashed var(--wb-border);
  text-align: center;
  font-size: 12.5px;
  color: var(--wb-muted);
}

.bd-done-card {
  border: 1px solid var(--wb-border);
  border-radius: 0;
  background: var(--wb-surface);
  padding: 11px 12px 9px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.bd-done-card:hover {
  border-color: var(--wb-border-strong);
  background: var(--wb-surface-subtle);
}

.bd-done-card-body {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.bd-done-card-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.bd-done-card-title {
  margin: 0;
  font-size: 14px;
  font-weight: 500;
  line-height: 1.45;
  color: var(--wb-muted);
  text-decoration: line-through;
  word-break: break-word;
}

.bd-drawer-enter-active,
.bd-drawer-leave-active {
  transition: opacity 160ms ease;
}

.bd-drawer-enter-active .bd-drawer-panel,
.bd-drawer-leave-active .bd-drawer-panel {
  transition: transform 180ms cubic-bezier(0.22, 1, 0.36, 1);
}

.bd-drawer-enter-from,
.bd-drawer-leave-to {
  opacity: 0;
}

.bd-drawer-enter-from .bd-drawer-panel,
.bd-drawer-leave-to .bd-drawer-panel {
  transform: translateX(100%);
}

/* Sharp Lightbox Modal */
.bd-lightbox {
  position: fixed;
  inset: 0;
  z-index: 100;
  background: rgba(0, 0, 0, 0.9);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}

.bd-lightbox-arrow {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  z-index: 1;
  display: grid;
  place-items: center;
  width: 42px;
  height: 42px;
  padding: 0;
  border: 1px solid rgba(255, 255, 255, 0.28);
  border-radius: 0;
  background: rgba(0, 0, 0, 0.68);
  color: #FFFFFF;
}

.bd-lightbox-arrow.is-prev {
  left: clamp(8px, 2vw, 32px);
}

.bd-lightbox-arrow.is-next {
  right: clamp(8px, 2vw, 32px);
}

.bd-lightbox-arrow:hover {
  background: rgba(0, 0, 0, 0.92);
  border-color: rgba(255, 255, 255, 0.55);
}

.bd-lightbox-arrow:focus-visible {
  outline: 2px solid #FFFFFF;
  outline-offset: 2px;
}

.bd-lightbox-frame {
  max-width: 92vw;
  max-height: 92vh;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.bd-lightbox-img {
  max-width: 92vw;
  max-height: calc(92vh - 48px);
  border: 1px solid #2F3336;
  border-radius: 0;
  object-fit: contain;
}

.bd-lightbox-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  color: #E7E9EA;
  font-size: 13px;
}

.bd-lightbox-name {
  display: flex;
  align-items: center;
  gap: 8px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bd-lightbox-counter {
  font-family: var(--wb-font-mono);
  font-size: 12px;
  color: #8B98A5;
  flex-shrink: 0;
}

.bd-lightbox-actions {
  display: flex;
  gap: 8px;
  flex-shrink: 0;
}

.bd-lightbox-btn {
  border: 1px solid #464B50;
  border-radius: 0;
  background: #000000;
  color: #E7E9EA;
  text-decoration: none;
  padding: 5px 12px;
  font-size: 12.5px;
  line-height: 1.4;
}

.bd-lightbox-btn:hover {
  border-color: #E7E9EA;
  background: #16181C;
}

/* Responsive */
@media (max-width: 920px) {
  .bd-workspace {
    border-left: none;
    border-right: none;
  }
}

@media (max-width: 720px) {
  .bd-topbar {
    flex-wrap: wrap;
    gap: 10px;
    padding: 10px 14px;
  }

  .bd-topbar-right {
    width: 100%;
  }

  .bd-search-wrap {
    flex: 1;
    width: auto;
  }

  .bd-composer {
    padding: 10px 14px;
  }

  .bd-composer-row {
    flex-wrap: wrap;
  }

  .bd-title-input {
    flex: 1 1 100%;
  }

  .bd-edit-top {
    flex-wrap: wrap;
  }

  .bd-edit-title {
    flex: 1 1 100%;
  }

  .bd-list-scroll {
    padding: 12px 14px 20px;
  }
}
</style>
