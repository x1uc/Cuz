<script setup lang="ts">
import DatePicker from '../../internal/DatePicker.vue'
import TimePicker24h from '../../internal/TimePicker24h.vue'

useHead({ title: '日程提醒 - Workbench' })

type TaskStatus = 'pending' | 'done' | 'cancelled'

interface TaskItem {
  id: string
  taskDate: string
  weekday: number
  weekdayLabel: string
  templateId: string | null
  isFromTemplate: boolean
  title: string
  notes: string | null
  remindTime: string
  remindAt: string
  status: TaskStatus
  remindedAt: string | null
  completedAt: string | null
}

interface TaskTemplate {
  id: string
  title: string
  notes: string | null
  weekday: number
  weekdayLabel: string
  remindTime: string
  isActive: boolean
  sortOrder: number
}

interface DailyResponse {
  date: string
  today: string
  weekday: number
  timeZone: string
  items: TaskItem[]
}

const WEEKDAYS = [
  { num: 1, label: '周一', short: '一' },
  { num: 2, label: '周二', short: '二' },
  { num: 3, label: '周三', short: '三' },
  { num: 4, label: '周四', short: '四' },
  { num: 5, label: '周五', short: '五' },
  { num: 6, label: '周六', short: '六' },
  { num: 7, label: '周日', short: '日' }
]

const activeTab = ref<'daily' | 'templates'>('daily')
const selectedDate = ref<string>('')
const todayStr = ref<string>('')
const windowOffsetDays = ref<number>(0)
const errorMsg = ref<string | null>(null)
const isTestingReminder = ref(false)
const noticeMsg = ref<{ ok: boolean; text: string } | null>(null)

// Daily composer state
const newTitle = ref('')
const newTime = ref('09:00')
const newNotes = ref('')
const isAddingTask = ref(false)

// Weekly template state
const selectedWeekday = ref<number>(1)
const tplTitle = ref('')
const tplTime = ref('09:00')
const tplNotes = ref('')
const tplWeekdays = ref<number[]>([1])
const isAddingTpl = ref(false)

const { data: dailyData, pending: isLoadingDaily, refresh: refreshDaily } = await useFetch<DailyResponse>('/api/tasks/items', {
  query: computed(() => (selectedDate.value ? { date: selectedDate.value } : {}))
})

const { data: templatesData, pending: isLoadingTemplates, refresh: refreshTemplates } = await useFetch<{ items: TaskTemplate[] }>('/api/tasks/templates')

watch(
  dailyData,
  (val) => {
    if (!val) return
    todayStr.value = val.today
    if (!selectedDate.value) {
      selectedDate.value = val.date
      selectedWeekday.value = val.weekday
      tplWeekdays.value = [val.weekday]
    }
  },
  { immediate: true }
)

const dailyItems = computed(() => dailyData.value?.items ?? [])
const allTemplates = computed(() => templatesData.value?.items ?? [])

const stats = computed(() => {
  const list = dailyItems.value.filter((i) => i.status !== 'cancelled')
  const done = list.filter((i) => i.status === 'done').length
  return { done, total: list.length }
})

const parseDateParts = (dateStr: string): Date => {
  const [y, m, d] = dateStr.split('-').map(Number)
  return new Date(Date.UTC(y!, m! - 1, d!))
}

const formatDateUTC = (dt: Date): string => {
  const y = dt.getUTCFullYear()
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0')
  const d = String(dt.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

const addDays = (dateStr: string, delta: number): string => {
  const dt = parseDateParts(dateStr)
  dt.setUTCDate(dt.getUTCDate() + delta)
  return formatDateUTC(dt)
}

const getIsoWeekdayFromStr = (dateStr: string): number => {
  const day = parseDateParts(dateStr).getUTCDay()
  return day === 0 ? 7 : day
}

const currentWeekDays = computed(() => {
  const baseToday = todayStr.value
  if (!baseToday) return []
  const yesterday = addDays(baseToday, -1)
  const tomorrow = addDays(baseToday, 1)
  // Default window (offset 0): yesterday (-1), today (0), and the next 5 days (+1 .. +5)
  const startOffset = -1 + windowOffsetDays.value
  return Array.from({ length: 7 }, (_, idx) => {
    const date = addDays(baseToday, startOffset + idx)
    const iso = getIsoWeekdayFromStr(date)
    const weekdayName = WEEKDAYS.find((w) => w.num === iso)?.label ?? ''
    const topLabel = date === yesterday
      ? '昨天'
      : date === baseToday
        ? '今天'
        : date === tomorrow
          ? '明天'
          : weekdayName
    return {
      date,
      topLabel,
      weekdayName,
      dateShort: `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`,
      isToday: date === baseToday,
      isSelected: date === selectedDate.value
    }
  })
})

const selectedDateLabel = computed(() => {
  const d = selectedDate.value || todayStr.value
  if (!d) return ''
  const iso = getIsoWeekdayFromStr(d)
  const wd = WEEKDAYS.find((w) => w.num === iso)?.label ?? ''
  return `${d} ${wd}`
})

const shiftWindow = (deltaDays: number) => {
  windowOffsetDays.value += deltaDays
  const firstDay = currentWeekDays.value[0]
  if (firstDay && !currentWeekDays.value.some((d) => d.date === selectedDate.value)) {
    selectedDate.value = firstDay.date
  }
}

const jumpToday = () => {
  windowOffsetDays.value = 0
  if (todayStr.value) selectedDate.value = todayStr.value
}

const onCalendarPick = (pickedDate: string) => {
  selectedDate.value = pickedDate
  if (!todayStr.value) return
  const diffDays = Math.round(
    (parseDateParts(pickedDate).getTime() - parseDateParts(todayStr.value).getTime()) / 86400000
  )
  // Keep default window (yesterday..+5) whenever picked date already falls inside it
  if (diffDays >= -1 && diffDays <= 5) {
    windowOffsetDays.value = 0
  } else {
    // Center the 7-day strip with picked date at slot index 1
    windowOffsetDays.value = diffDays
  }
}

const addAdhocTask = async () => {
  const title = newTitle.value.trim()
  if (!title || isAddingTask.value) return
  isAddingTask.value = true
  errorMsg.value = null

  try {
    await $fetch('/api/tasks/items', {
      method: 'POST',
      body: {
        taskDate: selectedDate.value || todayStr.value,
        title,
        remindTime: newTime.value || '09:00',
        notes: newNotes.value.trim() || null
      }
    })
    newTitle.value = ''
    newNotes.value = ''
    await refreshDaily()
  } catch (err: unknown) {
    errorMsg.value = (err as { data?: { statusMessage?: string } })?.data?.statusMessage || '添加任务失败'
  } finally {
    isAddingTask.value = false
  }
}

const setTaskStatus = async (item: TaskItem, status: TaskStatus) => {
  errorMsg.value = null
  try {
    await $fetch(`/api/tasks/items/${item.id}`, {
      method: 'PATCH',
      body: { status }
    })
    await refreshDaily()
  } catch {
    errorMsg.value = '更新任务状态失败'
  }
}

const toggleDone = (item: TaskItem) => {
  const next: TaskStatus = item.status === 'done' ? 'pending' : 'done'
  return setTaskStatus(item, next)
}

const toggleCancel = (item: TaskItem) => {
  const next: TaskStatus = item.status === 'cancelled' ? 'pending' : 'cancelled'
  return setTaskStatus(item, next)
}

const removeAdhocTask = async (item: TaskItem) => {
  errorMsg.value = null
  try {
    await $fetch(`/api/tasks/items/${item.id}`, { method: 'DELETE' })
    await refreshDaily()
  } catch {
    errorMsg.value = '删除任务失败'
  }
}

// Weekly templates logic
const templatesForSelectedDay = computed(() => {
  return allTemplates.value.filter((t) => t.weekday === selectedWeekday.value)
})

const templateCountByWeekday = computed(() => {
  const counts: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0 }
  for (const t of allTemplates.value) {
    if (t.isActive) counts[t.weekday] = (counts[t.weekday] ?? 0) + 1
  }
  return counts
})

const selectWeekdayTab = (num: number) => {
  selectedWeekday.value = num
  tplWeekdays.value = [num]
}

const toggleDraftWeekday = (num: number) => {
  if (tplWeekdays.value.includes(num)) {
    if (tplWeekdays.value.length > 1) {
      tplWeekdays.value = tplWeekdays.value.filter((d) => d !== num)
    }
  } else {
    tplWeekdays.value = [...tplWeekdays.value, num].sort((a, b) => a - b)
  }
}

const addTemplates = async () => {
  const title = tplTitle.value.trim()
  if (!title || tplWeekdays.value.length === 0 || isAddingTpl.value) return
  isAddingTpl.value = true
  errorMsg.value = null

  try {
    await $fetch('/api/tasks/templates', {
      method: 'POST',
      body: {
        weekdays: tplWeekdays.value,
        title,
        remindTime: tplTime.value || '09:00',
        notes: tplNotes.value.trim() || null
      }
    })
    tplTitle.value = ''
    tplNotes.value = ''
    await Promise.all([refreshTemplates(), refreshDaily()])
  } catch (err: unknown) {
    errorMsg.value = (err as { data?: { statusMessage?: string } })?.data?.statusMessage || '保存周模板失败'
  } finally {
    isAddingTpl.value = false
  }
}

const toggleTemplateActive = async (tpl: TaskTemplate) => {
  errorMsg.value = null
  try {
    await $fetch(`/api/tasks/templates/${tpl.id}`, {
      method: 'PATCH',
      body: { isActive: !tpl.isActive }
    })
    await Promise.all([refreshTemplates(), refreshDaily()])
  } catch {
    errorMsg.value = '更新模板状态失败'
  }
}

const removeTemplate = async (tpl: TaskTemplate) => {
  errorMsg.value = null
  try {
    await $fetch(`/api/tasks/templates/${tpl.id}`, { method: 'DELETE' })
    await Promise.all([refreshTemplates(), refreshDaily()])
  } catch {
    errorMsg.value = '删除模板失败'
  }
}

type ReminderTestResponse =
  | {
      mode: 'due'
      ok: boolean
      allSucceeded: boolean
      sentCount: number
      failedCount: number
      itemIds: string[]
    }
  | {
      mode: 'test'
      ok: boolean
      allSucceeded: boolean
      taskTitle: string
      results: Array<{ channelId: string; ok: boolean; error?: string; imageError?: string }>
    }

const triggerReminderTest = async () => {
  if (isTestingReminder.value) return
  isTestingReminder.value = true
  errorMsg.value = null
  noticeMsg.value = null

  try {
    const res = await $fetch<ReminderTestResponse>('/api/tasks/reminders/test', {
      method: 'POST'
    })
    if (res.mode === 'due') {
      await refreshDaily()
      if (res.ok && res.allSucceeded) {
        noticeMsg.value = { ok: true, text: `已立即触发定时器，推送 ${res.sentCount} 条到期提醒` }
      } else if (res.ok) {
        noticeMsg.value = { ok: false, text: `已推送 ${res.sentCount} 条到期提醒，另有 ${res.failedCount} 条失败或日程图未送达` }
      } else {
        noticeMsg.value = { ok: false, text: `触发 ${res.itemIds.length} 条到期提醒，但未能送达（请检查消息渠道连接）` }
      }
      return
    }

    if (res.ok && res.allSucceeded) {
      noticeMsg.value = { ok: true, text: `已发送测试提醒（含日程图）：${res.taskTitle}` }
    } else if (res.ok) {
      const imageErr = res.results.find(item => item.imageError)?.imageError
      noticeMsg.value = { ok: false, text: `文字已发送，但日程图失败：${imageErr || '未知错误'}` }
    } else {
      const err = res.results.find(item => !item.ok && item.error)?.error
      noticeMsg.value = { ok: false, text: `测试提醒发送失败：${err || '当前没有已连接的消息渠道'}` }
    }
  } catch {
    errorMsg.value = '触发提醒测试失败'
  } finally {
    isTestingReminder.value = false
  }
}
</script>

<template>
  <section class="tk-viewport">
    <div class="tk-column">
      <!-- Top Bar -->
      <header class="tk-topbar">
        <div class="tk-topbar-left">
          <h1>日程提醒</h1>
          <span v-if="activeTab === 'daily'" class="tk-progress">
            {{ stats.done }} / {{ stats.total }}
          </span>
        </div>

        <div class="tk-topbar-right">
          <button
            type="button"
            class="tk-test-btn"
            :disabled="isTestingReminder"
            @click="triggerReminderTest"
          >
            {{ isTestingReminder ? '发送中...' : '提醒测试' }}
          </button>

          <nav class="tk-tabs" aria-label="视图切换">
            <button
              type="button"
              class="tk-tab"
              :class="{ 'is-active': activeTab === 'daily' }"
              @click="activeTab = 'daily'"
            >
              每日清单
            </button>
            <button
              type="button"
              class="tk-tab"
              :class="{ 'is-active': activeTab === 'templates' }"
              @click="activeTab = 'templates'"
            >
              周模板
            </button>
          </nav>
        </div>
      </header>

      <p v-if="errorMsg" class="tk-error">{{ errorMsg }}</p>
      <p
        v-if="noticeMsg"
        class="tk-notice"
        :class="noticeMsg.ok ? 'is-ok' : 'is-warn'"
        role="status"
      >
        {{ noticeMsg.text }}
      </p>

      <!-- VIEW 1: DAILY SCHEDULE -->
      <template v-if="activeTab === 'daily'">
        <div class="tk-calendar-bar">
          <div class="tk-calendar-head">
            <div class="tk-calendar-nav">
              <button type="button" class="tk-nav-btn" aria-label="前 7 天" @click="shiftWindow(-7)">
                前 7 天
              </button>
              <span class="tk-date-heading">{{ selectedDateLabel }}</span>
              <button type="button" class="tk-nav-btn" aria-label="后 7 天" @click="shiftWindow(7)">
                后 7 天
              </button>
            </div>

            <div class="tk-calendar-tools">
              <button
                v-if="windowOffsetDays !== 0 || (selectedDate && selectedDate !== todayStr)"
                type="button"
                class="tk-nav-btn is-accent"
                @click="jumpToday"
              >
                回到今天
              </button>
              <DatePicker
                :model-value="selectedDate"
                :today="todayStr"
                aria-label="打开日历选择日期"
                @update:model-value="onCalendarPick"
              />
            </div>
          </div>

          <div class="tk-week-strip" role="tablist" aria-label="近七日日期">
            <button
              v-for="day in currentWeekDays"
              :key="day.date"
              type="button"
              role="tab"
              :aria-selected="day.isSelected"
              class="tk-day-cell"
              :class="{ 'is-selected': day.isSelected, 'is-today': day.isToday }"
              @click="selectedDate = day.date"
            >
              <span class="tk-day-wd">{{ day.topLabel }}</span>
              <span class="tk-day-num">{{ day.dateShort }}</span>
            </button>
          </div>
        </div>

        <!-- Add Ad-hoc Task -->
        <form class="tk-composer" @submit.prevent="addAdhocTask">
          <div class="tk-composer-row">
            <TimePicker24h v-model="newTime" aria-label="临时任务提醒时间" />
            <input
              v-model="newTitle"
              type="text"
              class="tk-title-input"
              placeholder="为这一天添加一条临时任务..."
            >
            <button
              type="submit"
              class="tk-primary-btn"
              :disabled="!newTitle.trim() || isAddingTask"
            >
              {{ isAddingTask ? '添加中' : '添加' }}
            </button>
          </div>
          <input
            v-model="newNotes"
            type="text"
            class="tk-notes-input"
            placeholder="备注（可选）"
          >
        </form>

        <!-- Daily Task List -->
        <div v-if="isLoadingDaily && dailyItems.length === 0" class="tk-empty">
          正在加载当天任务...
        </div>

        <div v-else-if="dailyItems.length === 0" class="tk-empty">
          <p class="tk-empty-title">这一天还没有安排任务</p>
          <p class="tk-empty-desc">在上方添加一条临时任务，或切到「周模板」配置周一至周日的固定日程。</p>
        </div>

        <div v-else class="tk-list">
          <article
            v-for="item in dailyItems"
            :key="item.id"
            class="tk-row"
            :class="`is-${item.status}`"
          >
            <button
              type="button"
              class="tk-check"
              :class="{ 'is-checked': item.status === 'done' }"
              :disabled="item.status === 'cancelled'"
              :aria-label="item.status === 'done' ? '标记为未完成' : '标记为已完成'"
              @click="toggleDone(item)"
            >
              <svg
                v-if="item.status === 'done'"
                viewBox="0 0 16 16"
                width="12"
                height="12"
                fill="none"
                stroke="currentColor"
                stroke-width="2.2"
                stroke-linecap="square"
                aria-hidden="true"
              >
                <polyline points="3 8.5 6.5 12 13 4.5" />
              </svg>
            </button>

            <span class="tk-row-time">{{ item.remindTime }}</span>

            <div class="tk-row-main">
              <div class="tk-row-title-line">
                <span class="tk-row-title">{{ item.title }}</span>
                <span v-if="item.isFromTemplate" class="tk-badge">周模板</span>
                <span v-if="item.remindedAt" class="tk-badge is-reminded">已提醒</span>
                <span v-if="item.status === 'cancelled'" class="tk-badge is-cancelled">已取消</span>
              </div>
              <p v-if="item.notes" class="tk-row-notes">{{ item.notes }}</p>
            </div>

            <div class="tk-row-actions">
              <button
                type="button"
                class="tk-icon-btn"
                :title="item.status === 'cancelled' ? '恢复任务' : '取消今天这项任务'"
                :aria-label="item.status === 'cancelled' ? '恢复任务' : '取消任务'"
                @click="toggleCancel(item)"
              >
                <svg
                  v-if="item.status === 'cancelled'"
                  viewBox="0 0 24 24"
                  width="15"
                  height="15"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.9"
                  stroke-linecap="square"
                  aria-hidden="true"
                >
                  <path d="M4 12a8 8 0 1 0 2.3-5.7" />
                  <path d="M4 4v5h5" />
                </svg>
                <svg
                  v-else
                  viewBox="0 0 24 24"
                  width="15"
                  height="15"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.9"
                  stroke-linecap="square"
                  aria-hidden="true"
                >
                  <circle cx="12" cy="12" r="8" />
                  <path d="m7 7 10 10" />
                </svg>
              </button>

              <button
                v-if="!item.isFromTemplate"
                type="button"
                class="tk-icon-btn is-danger"
                title="删除临时任务"
                aria-label="删除临时任务"
                @click="removeAdhocTask(item)"
              >
                <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="square" aria-hidden="true">
                  <path d="M4 7h16" />
                  <path d="M9 4h6" />
                  <path d="M6 7l1 13h10l1-13" />
                </svg>
              </button>
            </div>
          </article>
        </div>
      </template>

      <!-- VIEW 2: WEEKLY TEMPLATES (MON-SUN) -->
      <template v-else>
        <div class="tk-weekday-tabs" role="tablist" aria-label="周一至周日模板">
          <button
            v-for="wd in WEEKDAYS"
            :key="wd.num"
            type="button"
            role="tab"
            :aria-selected="selectedWeekday === wd.num"
            class="tk-wd-tab"
            :class="{ 'is-selected': selectedWeekday === wd.num }"
            @click="selectWeekdayTab(wd.num)"
          >
            <span>{{ wd.label }}</span>
            <span class="tk-wd-count">{{ templateCountByWeekday[wd.num] ?? 0 }}</span>
          </button>
        </div>

        <form class="tk-composer" @submit.prevent="addTemplates">
          <div class="tk-composer-row">
            <TimePicker24h v-model="tplTime" aria-label="周模板提醒时间" />
            <input
              v-model="tplTitle"
              type="text"
              class="tk-title-input"
              placeholder="添加每周重复任务..."
            >
            <button
              type="submit"
              class="tk-primary-btn"
              :disabled="!tplTitle.trim() || isAddingTpl"
            >
              {{ isAddingTpl ? '保存中' : '保存模板' }}
            </button>
          </div>

          <input
            v-model="tplNotes"
            type="text"
            class="tk-notes-input"
            placeholder="备注（可选）"
          >

          <div class="tk-apply-days">
            <span class="tk-apply-label">应用到：</span>
            <button
              v-for="wd in WEEKDAYS"
              :key="wd.num"
              type="button"
              class="tk-day-chip"
              :class="{ 'is-active': tplWeekdays.includes(wd.num) }"
              @click="toggleDraftWeekday(wd.num)"
            >
              {{ wd.short }}
            </button>
            <button
              type="button"
              class="tk-quick-chip"
              @click="tplWeekdays = [1, 2, 3, 4, 5]"
            >
              工作日
            </button>
            <button
              type="button"
              class="tk-quick-chip"
              @click="tplWeekdays = [1, 2, 3, 4, 5, 6, 7]"
            >
              每天
            </button>
          </div>
        </form>

        <div v-if="isLoadingTemplates && allTemplates.length === 0" class="tk-empty">
          正在加载周模板...
        </div>

        <div v-else-if="templatesForSelectedDay.length === 0" class="tk-empty">
          <p class="tk-empty-title">{{ WEEKDAYS.find((w) => w.num === selectedWeekday)?.label }}还没有模板任务</p>
          <p class="tk-empty-desc">设置好提醒时间和任务标题后，以后每到这一天都会自动出现在「每日清单」里并按时提醒。</p>
        </div>

        <div v-else class="tk-list">
          <article
            v-for="tpl in templatesForSelectedDay"
            :key="tpl.id"
            class="tk-row"
            :class="{ 'is-paused': !tpl.isActive }"
          >
            <button
              type="button"
              class="tk-state-toggle"
              :class="{ 'is-on': tpl.isActive }"
              :title="tpl.isActive ? '点击暂停该模板' : '点击启用该模板'"
              @click="toggleTemplateActive(tpl)"
            >
              {{ tpl.isActive ? '启用' : '暂停' }}
            </button>

            <span class="tk-row-time">{{ tpl.remindTime }}</span>

            <div class="tk-row-main">
              <div class="tk-row-title-line">
                <span class="tk-row-title">{{ tpl.title }}</span>
              </div>
              <p v-if="tpl.notes" class="tk-row-notes">{{ tpl.notes }}</p>
            </div>

            <div class="tk-row-actions">
              <button
                type="button"
                class="tk-icon-btn is-danger"
                title="删除模板及全部关联任务"
                aria-label="删除模板及全部关联任务"
                @click="removeTemplate(tpl)"
              >
                <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="square" aria-hidden="true">
                  <path d="M4 7h16" />
                  <path d="M9 4h6" />
                  <path d="M6 7l1 13h10l1-13" />
                </svg>
              </button>
            </div>
          </article>
        </div>
      </template>
    </div>
  </section>
</template>

<style scoped>
.tk-viewport {
  flex: 1;
  min-height: 0;
  width: 100%;
  overflow-y: auto;
  overflow-x: hidden;
  background: var(--wb-surface);
  display: flex;
  justify-content: center;
}

.tk-column {
  width: 100%;
  max-width: 780px;
  min-height: 100%;
  border-left: 1px solid var(--wb-border);
  border-right: 1px solid var(--wb-border);
  display: flex;
  flex-direction: column;
}

.tk-topbar {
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
  gap: 16px;
}

.tk-topbar-left {
  display: flex;
  align-items: baseline;
  gap: 10px;
}

.tk-topbar-left h1 {
  margin: 0;
  font-size: 17px;
  font-weight: 700;
}

.tk-progress {
  font-family: var(--wb-font-mono);
  font-size: 12px;
  color: var(--wb-muted);
}

.tk-topbar-right {
  display: flex;
  align-items: center;
  gap: 10px;
}

.tk-test-btn {
  height: 30px;
  padding: 0 12px;
  border: 1px solid var(--wb-border);
  border-radius: 0;
  background: var(--wb-surface);
  color: var(--wb-ink);
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
}

.tk-test-btn:hover:not(:disabled) {
  background: var(--wb-hover);
  border-color: var(--wb-border-strong);
}

.tk-test-btn:disabled {
  opacity: 0.6;
  cursor: wait;
}

.tk-tabs {
  display: flex;
  border: 1px solid var(--wb-border);
}

.tk-tab {
  border: none;
  border-radius: 0;
  background: transparent;
  color: var(--wb-muted);
  height: 30px;
  padding: 0 14px;
  font-size: 13px;
  font-weight: 600;
}

.tk-tab + .tk-tab {
  border-left: 1px solid var(--wb-border);
}

.tk-tab.is-active {
  background: var(--wb-btn-primary-bg);
  color: var(--wb-btn-primary-fg);
}

.tk-error,
.tk-notice {
  margin: 0;
  padding: 10px 18px;
  border-bottom: 1px solid var(--wb-border);
  font-size: 13px;
}

.tk-error,
.tk-notice.is-warn {
  color: var(--wb-danger);
}

.tk-notice.is-ok {
  color: var(--wb-timer-accent);
}

/* Calendar Strip */
.tk-calendar-bar {
  border-bottom: 1px solid var(--wb-border);
}

.tk-calendar-head {
  padding: 12px 18px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.tk-calendar-nav,
.tk-calendar-tools {
  display: flex;
  align-items: center;
  gap: 8px;
}

.tk-date-heading {
  font-family: var(--wb-font-mono);
  font-size: 14px;
  font-weight: 600;
  padding: 0 6px;
}

.tk-nav-btn {
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--wb-border);
  border-radius: 0;
  background: var(--wb-surface);
  color: var(--wb-ink);
  font-size: 12.5px;
  font-weight: 500;
}

.tk-nav-btn:hover {
  background: var(--wb-hover);
  border-color: var(--wb-border-strong);
}

.tk-nav-btn.is-accent {
  color: var(--wb-accent);
  border-color: var(--wb-accent);
}

.tk-week-strip,
.tk-weekday-tabs {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  border-top: 1px solid var(--wb-border);
}

.tk-weekday-tabs {
  border-top: none;
  border-bottom: 1px solid var(--wb-border);
}

.tk-day-cell,
.tk-wd-tab {
  border: none;
  border-radius: 0;
  background: transparent;
  padding: 10px 4px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
  color: var(--wb-muted);
  position: relative;
}

.tk-day-cell + .tk-day-cell,
.tk-wd-tab + .tk-wd-tab {
  border-left: 1px solid var(--wb-border);
}

.tk-day-cell:hover,
.tk-wd-tab:hover {
  background: var(--wb-hover);
  color: var(--wb-ink);
}

.tk-day-cell.is-selected,
.tk-wd-tab.is-selected {
  background: var(--wb-surface-subtle);
  color: var(--wb-ink);
  box-shadow: inset 0 -2px 0 var(--wb-accent);
}

.tk-day-wd {
  font-size: 11.5px;
}

.tk-day-num,
.tk-wd-count {
  font-family: var(--wb-font-mono);
  font-size: 13.5px;
  font-weight: 600;
}

.tk-day-cell.is-today .tk-day-num {
  color: var(--wb-accent);
}

/* Composer */
.tk-composer {
  padding: 14px 18px;
  border-bottom: 1px solid var(--wb-border);
  background: var(--wb-surface-subtle);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.tk-composer-row {
  display: flex;
  gap: 8px;
}

.tk-title-input {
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

.tk-notes-input {
  width: 100%;
  height: 32px;
  padding: 0 12px;
  border: 1px solid var(--wb-border);
  border-radius: 0;
  background: var(--wb-surface);
  font-size: 13px;
  outline: none;
}

.tk-title-input:focus,
.tk-notes-input:focus {
  border-color: var(--wb-accent);
}

.tk-primary-btn {
  border: none;
  border-radius: 0;
  background: var(--wb-btn-primary-bg);
  color: var(--wb-btn-primary-fg);
  height: 36px;
  padding: 0 18px;
  font-size: 13.5px;
  font-weight: 700;
  flex-shrink: 0;
}

.tk-primary-btn:hover:not(:disabled) {
  background: var(--wb-btn-primary-hover);
}

.tk-primary-btn:disabled {
  opacity: 0.4;
  cursor: default;
}

.tk-apply-days {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.tk-apply-label {
  font-size: 12px;
  color: var(--wb-muted);
}

.tk-day-chip,
.tk-quick-chip {
  height: 26px;
  padding: 0 9px;
  border: 1px solid var(--wb-border);
  border-radius: 0;
  background: var(--wb-surface);
  color: var(--wb-muted);
  font-size: 12px;
  font-weight: 500;
}

.tk-day-chip.is-active {
  background: var(--wb-accent-soft);
  border-color: var(--wb-accent);
  color: var(--wb-accent);
  font-weight: 600;
}

.tk-quick-chip:hover {
  color: var(--wb-ink);
  border-color: var(--wb-border-strong);
}

/* Task Rows */
.tk-list {
  display: flex;
  flex-direction: column;
}

.tk-row {
  display: flex;
  align-items: flex-start;
  gap: 14px;
  padding: 14px 18px;
  border-bottom: 1px solid var(--wb-border);
  transition: background-color 100ms ease;
}

.tk-row:hover {
  background: var(--wb-hover);
}

.tk-row.is-done .tk-row-title,
.tk-row.is-cancelled .tk-row-title,
.tk-row.is-paused .tk-row-title {
  text-decoration: line-through;
  color: var(--wb-muted);
}

.tk-row.is-cancelled,
.tk-row.is-paused {
  opacity: 0.68;
}

.tk-check {
  width: 20px;
  height: 20px;
  margin-top: 1px;
  flex-shrink: 0;
  padding: 0;
  border: 1px solid var(--wb-border-strong);
  border-radius: 0;
  background: transparent;
  color: #FFFFFF;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.tk-check.is-checked {
  background: var(--wb-timer-accent);
  border-color: var(--wb-timer-accent);
}

.tk-check:disabled {
  opacity: 0.35;
  cursor: default;
}

.tk-state-toggle {
  height: 24px;
  padding: 0 8px;
  flex-shrink: 0;
  border: 1px solid var(--wb-border);
  border-radius: 0;
  background: transparent;
  color: var(--wb-muted);
  font-size: 11.5px;
  font-weight: 600;
}

.tk-state-toggle.is-on {
  border-color: var(--wb-timer-accent);
  background: var(--wb-timer-soft);
  color: var(--wb-timer-accent);
}

.tk-row-time {
  font-family: var(--wb-font-mono);
  font-size: 13.5px;
  font-weight: 600;
  color: var(--wb-ink);
  min-width: 48px;
  padding-top: 1px;
  flex-shrink: 0;
}

.tk-row-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.tk-row-title-line {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.tk-row-title {
  font-size: 15px;
  font-weight: 500;
  color: var(--wb-ink);
  word-break: break-word;
}

.tk-badge {
  font-size: 11px;
  font-weight: 600;
  padding: 1px 6px;
  border: 1px solid var(--wb-border);
  color: var(--wb-muted);
}

.tk-badge.is-reminded {
  border-color: var(--wb-accent);
  color: var(--wb-accent);
}

.tk-badge.is-cancelled {
  border-color: var(--wb-danger-border);
  color: var(--wb-danger);
}

.tk-row-notes {
  margin: 0;
  font-size: 13px;
  color: var(--wb-muted);
  line-height: 1.5;
}

.tk-row-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.tk-icon-btn {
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
}

.tk-icon-btn:hover {
  color: var(--wb-ink);
  border-color: var(--wb-border);
  background: var(--wb-surface);
}

.tk-icon-btn.is-danger:hover {
  color: var(--wb-danger);
  border-color: var(--wb-danger-border);
}

.tk-empty {
  padding: 56px 24px;
  text-align: center;
  color: var(--wb-muted);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}

.tk-empty-title {
  margin: 0;
  font-size: 16px;
  font-weight: 650;
  color: var(--wb-ink);
}

.tk-empty-desc {
  margin: 0;
  max-width: 48ch;
  font-size: 13.5px;
  line-height: 1.65;
}

@media (max-width: 780px) {
  .tk-column {
    border-left: none;
    border-right: none;
  }

  .tk-composer-row {
    flex-wrap: wrap;
  }
}
</style>
