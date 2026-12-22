<script setup lang="ts">
import type {
  ChannelSnapshot,
  ChannelStatus,
  ChannelsOverview,
  SendChannelMessageResult
} from '#shared/channels'

useHead({ title: '消息渠道 - Workbench' })

const overview = ref<ChannelsOverview>()
const pendingChannelId = ref<string | null>(null)
const savingSettings = ref(false)
const requestError = ref('')
const pinInputs = reactive<Record<string, string>>({})
const credentialForms = reactive<Record<string, { token: string; chatId: string; origin: string }>>({})
const deliveryNotes = reactive<Record<string, { ok: boolean; text: string }>>({})

function getCredentialForm(channelId: string) {
  credentialForms[channelId] ??= { token: '', chatId: '', origin: '' }
  return credentialForms[channelId]
}

const controller = new AbortController()
let timer: ReturnType<typeof setTimeout> | undefined
let actionVersion = 0

const outboundChannels = computed(() =>
  (overview.value?.channels ?? []).filter(item => item.meta.capabilities.outbound)
)

const isAnyBinding = computed(() =>
  (overview.value?.channels ?? []).some(item => item.status.state === 'binding')
)

const effectiveDefaultLabel = computed(() => {
  const effectiveId = overview.value?.effectiveDefaultChannelId
  if (!effectiveId) return '当前暂无可用的已连接推送渠道'
  const found = overview.value?.channels.find(item => item.meta.id === effectiveId)
  return `当前生效：${found?.meta.name ?? effectiveId}`
})

function statusLabel(status: ChannelStatus): string {
  switch (status.state) {
    case 'connected':
      return '已连接'
    case 'binding':
      return '绑定中'
    case 'error':
      return '连接异常'
    default:
      return '未绑定'
  }
}

async function refresh() {
  const version = actionVersion
  try {
    if (!pendingChannelId.value && !savingSettings.value) {
      const current = await $fetch<ChannelsOverview>('/api/channels', {
        signal: controller.signal
      })
      if (version === actionVersion && !controller.signal.aborted) {
        overview.value = current
        requestError.value = ''
      }
    }
  } catch {
    if (version === actionVersion && !controller.signal.aborted) {
      requestError.value = '暂时无法读取消息渠道状态，正在重试。'
    }
  } finally {
    if (!controller.signal.aborted) {
      timer = setTimeout(refresh, isAnyBinding.value ? 1200 : 5000)
    }
  }
}

async function updateDefaultChannel(event: Event) {
  const target = event.target as HTMLSelectElement
  const nextId = target.value ? target.value : null
  if (savingSettings.value) return
  savingSettings.value = true
  actionVersion++
  requestError.value = ''
  try {
    overview.value = await $fetch<ChannelsOverview>('/api/channels/settings', {
      method: 'PATCH',
      headers: { 'x-workbench-request': 'channels' },
      body: { defaultChannelId: nextId },
      signal: controller.signal
    })
  } catch {
    if (!controller.signal.aborted) {
      requestError.value = '保存默认推送渠道失败，请稍后重试。'
    }
  } finally {
    savingSettings.value = false
  }
}

async function runChannelAction(
  channelId: string,
  payload: Record<string, unknown>
) {
  if (pendingChannelId.value) return
  pendingChannelId.value = channelId
  actionVersion++
  requestError.value = ''
  if (payload.action !== 'test') {
    delete deliveryNotes[channelId]
  }

  try {
    const response = await $fetch<{
      overview: ChannelsOverview
      delivery?: SendChannelMessageResult
    }>(`/api/channels/${encodeURIComponent(channelId)}/action`, {
      method: 'POST',
      headers: { 'x-workbench-request': 'channels' },
      body: payload,
      signal: controller.signal
    })
    overview.value = response.overview
    if (payload.action === 'pin') {
      pinInputs[channelId] = ''
    }
    if (payload.action === 'bind' && credentialForms[channelId]) {
      credentialForms[channelId].token = ''
    }
    if (response.delivery) {
      const item = response.delivery.results[0]
      deliveryNotes[channelId] = response.delivery.ok
        ? { ok: true, text: '测试消息已发送，请查收。' }
        : { ok: false, text: item?.error || '测试消息发送失败。' }
    }
  } catch (error) {
    if (!controller.signal.aborted) {
      const msg = error instanceof Error && 'data' in error
        ? String((error as { data?: { statusMessage?: string } }).data?.statusMessage || '')
        : ''
      requestError.value = msg || '操作未完成，请稍后重试。'
    }
  } finally {
    pendingChannelId.value = null
  }
}

function confirmDisconnect(item: ChannelSnapshot) {
  if (typeof window !== 'undefined' && !window.confirm(`确定要解除「${item.meta.name}」绑定吗？`)) {
    return
  }
  void runChannelAction(item.meta.id, { action: 'disconnect' })
}

onMounted(refresh)
onBeforeUnmount(() => {
  controller.abort()
  clearTimeout(timer)
})
</script>

<template>
  <section class="ch-page" aria-labelledby="channels-heading">
    <div class="ch-container">
      <header class="ch-header">
        <div>
          <h1 id="channels-heading">消息渠道</h1>
          <p class="ch-subtitle">
            工作台底层 IM 消息基础设施。绑定后可通过消息对话操作工作台，工具插件也可主动向你推送通知。
          </p>
        </div>
      </header>

      <p v-if="!overview && !requestError" class="ch-muted" role="status">
        正在读取消息渠道状态…
      </p>
      <p v-if="requestError" class="ch-error" role="alert">
        {{ requestError }}
      </p>

      <template v-if="overview">
        <div class="ch-settings-card">
          <div class="ch-settings-main">
            <label for="default-outbound-channel" class="ch-settings-label">默认推送渠道</label>
            <p class="ch-settings-hint">{{ effectiveDefaultLabel }}</p>
          </div>
          <select
            id="default-outbound-channel"
            class="ch-select"
            :value="overview.defaultChannelId ?? ''"
            :disabled="savingSettings"
            @change="updateDefaultChannel"
          >
            <option value="">自动选择（首个已连接渠道）</option>
            <option
              v-for="item in outboundChannels"
              :key="item.meta.id"
              :value="item.meta.id"
            >
              {{ item.meta.name }}
            </option>
          </select>
        </div>

        <div class="ch-list">
          <article
            v-for="item in overview.channels"
            :key="item.meta.id"
            class="ch-card"
          >
            <div class="ch-card-head">
              <div class="ch-card-title-row">
                <h2>{{ item.meta.name }}</h2>
                <span class="ch-cap-badge" v-if="item.meta.capabilities.inbound">接收消息</span>
                <span class="ch-cap-badge" v-if="item.meta.capabilities.outbound">主动推送</span>
              </div>
              <span
                class="ch-status-badge"
                :class="`is-${item.status.state}`"
                role="status"
              >
                {{ statusLabel(item.status) }}
              </span>
            </div>

            <p class="ch-card-desc">{{ item.meta.description }}</p>

            <template v-if="item.status.state === 'connected'">
              <p class="ch-hint">
                {{
                  item.meta.id === 'wechat'
                    ? '给微信里的 ClawBot 发一条私聊消息，例如「今天有什么任务？」'
                    : `已连接${item.status.accountLabel ? `（${item.status.accountLabel}）` : ''}，直接给机器人发私聊消息即可操作工作台。`
                }}
              </p>
              <div class="ch-actions">
                <button
                  v-if="item.meta.capabilities.outbound"
                  type="button"
                  class="ch-btn ch-btn-primary"
                  :disabled="pendingChannelId === item.meta.id"
                  @click="runChannelAction(item.meta.id, { action: 'test' })"
                >
                  {{ pendingChannelId === item.meta.id ? '处理中…' : '发送测试消息' }}
                </button>
                <button
                  type="button"
                  class="ch-btn ch-btn-danger"
                  :disabled="pendingChannelId === item.meta.id"
                  @click="confirmDisconnect(item)"
                >
                  解除绑定
                </button>
              </div>
              <p
                v-if="deliveryNotes[item.meta.id]"
                class="ch-delivery-note"
                :class="deliveryNotes[item.meta.id]?.ok ? 'is-ok' : 'is-fail'"
                role="status"
              >
                {{ deliveryNotes[item.meta.id]?.text }}
              </p>
            </template>

            <template v-else-if="item.status.state === 'binding'">
              <div v-if="item.status.qrImage" class="ch-scan">
                <img
                  :src="item.status.qrImage"
                  width="232"
                  height="232"
                  :alt="`${item.meta.name}绑定二维码`"
                >
                <div class="ch-scan-info">
                  <p>打开微信，扫描二维码并确认绑定。</p>
                  <form
                    v-if="item.status.needsPin"
                    class="ch-pin-form"
                    @submit.prevent="runChannelAction(item.meta.id, { action: 'pin', pin: pinInputs[item.meta.id] || '' })"
                  >
                    <label :for="`pin-${item.meta.id}`">微信显示的验证码</label>
                    <input
                      :id="`pin-${item.meta.id}`"
                      v-model.trim="pinInputs[item.meta.id]"
                      inputmode="numeric"
                      autocomplete="one-time-code"
                      pattern="[0-9]{1,12}"
                      maxlength="12"
                      required
                    >
                    <button
                      type="submit"
                      class="ch-btn ch-btn-primary"
                      :disabled="pendingChannelId === item.meta.id"
                    >
                      确认验证码
                    </button>
                  </form>
                </div>
              </div>
              <div v-else-if="item.status.detail" class="ch-pairing-box">
                <p class="ch-pairing-detail" role="status">{{ item.status.detail }}</p>
                <div class="ch-actions">
                  <button
                    type="button"
                    class="ch-btn ch-btn-secondary"
                    :disabled="pendingChannelId === item.meta.id"
                    @click="runChannelAction(item.meta.id, { action: 'disconnect' })"
                  >
                    取消绑定
                  </button>
                </div>
              </div>
              <p v-else class="ch-muted" role="status">正在生成二维码…</p>
            </template>

            <template v-else>
              <p v-if="item.status.state === 'error'" class="ch-error" role="alert">
                {{ item.status.message }}
              </p>
              <div v-if="item.meta.authMode === 'qr'" class="ch-actions">
                <button
                  type="button"
                  class="ch-btn ch-btn-primary"
                  :disabled="pendingChannelId === item.meta.id"
                  @click="runChannelAction(item.meta.id, { action: 'bind' })"
                >
                  {{ pendingChannelId === item.meta.id ? '正在连接…' : '扫码绑定' }}
                </button>
              </div>
              <form
                v-else-if="item.meta.authMode === 'credentials'"
                class="ch-cred-form"
                @submit.prevent="runChannelAction(item.meta.id, {
                  action: 'bind',
                  token: getCredentialForm(item.meta.id).token,
                  chatId: getCredentialForm(item.meta.id).chatId || undefined,
                  origin: getCredentialForm(item.meta.id).origin || undefined
                })"
              >
                <label class="ch-cred-field">
                  <span>Bot Token</span>
                  <input
                    v-model.trim="getCredentialForm(item.meta.id).token"
                    type="password"
                    autocomplete="off"
                    placeholder="从 @BotFather 获取的 Bot Token"
                    required
                  >
                </label>
                <div class="ch-cred-row">
                  <label class="ch-cred-field">
                    <span>Chat ID（可选）</span>
                    <input
                      v-model.trim="getCredentialForm(item.meta.id).chatId"
                      type="text"
                      inputmode="numeric"
                      placeholder="留空则发送验证码自动配对"
                    >
                  </label>
                  <label class="ch-cred-field">
                    <span>API 地址（可选）</span>
                    <input
                      v-model.trim="getCredentialForm(item.meta.id).origin"
                      type="url"
                      placeholder="默认 https://api.telegram.org"
                    >
                  </label>
                </div>
                <div class="ch-actions">
                  <button
                    type="submit"
                    class="ch-btn ch-btn-primary"
                    :disabled="pendingChannelId === item.meta.id"
                  >
                    {{ pendingChannelId === item.meta.id ? '正在验证…' : '连接绑定' }}
                  </button>
                </div>
              </form>
            </template>
          </article>
        </div>
      </template>
    </div>
  </section>
</template>

<style scoped>
.ch-page {
  flex: 1;
  min-height: 0;
  overflow: auto;
}

.ch-container {
  max-width: 760px;
  padding: 36px clamp(20px, 5vw, 56px);
  display: grid;
  gap: 20px;
}

.ch-header h1 {
  margin: 0 0 8px;
  font-size: 26px;
}

.ch-subtitle {
  margin: 0;
  color: var(--wb-muted);
}

.ch-muted {
  margin: 0;
  color: var(--wb-muted);
}

.ch-error {
  margin: 0;
  color: var(--wb-danger);
}

.ch-settings-card {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 16px 20px;
  border: 1px solid var(--wb-border);
  background: var(--wb-surface-subtle);
}

.ch-settings-label {
  display: block;
  font-weight: 700;
  margin-bottom: 4px;
}

.ch-settings-hint {
  margin: 0;
  font-size: 13px;
  color: var(--wb-muted);
}

.ch-select {
  min-width: 240px;
  min-height: 40px;
  padding: 8px 12px;
  border: 1px solid var(--wb-border-strong);
  background: var(--wb-surface);
  color: var(--wb-ink);
  font-size: 14px;
}

.ch-list {
  display: grid;
  gap: 16px;
}

.ch-card {
  border: 1px solid var(--wb-border);
  background: var(--wb-surface);
  padding: 20px;
  display: grid;
  gap: 14px;
}

.ch-card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.ch-card-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.ch-card-title-row h2 {
  margin: 0;
  font-size: 18px;
}

.ch-cap-badge {
  font-size: 12px;
  padding: 2px 8px;
  border: 1px solid var(--wb-border);
  color: var(--wb-muted);
}

.ch-status-badge {
  font-size: 12px;
  font-weight: 700;
  padding: 3px 10px;
  border: 1px solid var(--wb-border);
}

.ch-status-badge.is-connected {
  color: var(--wb-timer-accent);
  border-color: var(--wb-timer-accent);
  background: var(--wb-timer-soft);
}

.ch-status-badge.is-binding {
  color: var(--wb-accent);
  border-color: var(--wb-accent);
  background: var(--wb-accent-soft);
}

.ch-status-badge.is-error {
  color: var(--wb-danger);
  border-color: var(--wb-danger-border);
}

.ch-status-badge.is-unbound {
  color: var(--wb-muted);
}

.ch-card-desc,
.ch-hint {
  margin: 0;
  color: var(--wb-muted);
}

.ch-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.ch-btn {
  min-height: 40px;
  padding: 8px 16px;
  font-size: 14px;
  font-weight: 700;
  border: 1px solid transparent;
}

.ch-btn:disabled {
  opacity: 0.65;
  cursor: wait;
}

.ch-btn-primary {
  background: var(--wb-btn-primary-bg);
  color: var(--wb-btn-primary-fg);
}

.ch-btn-primary:hover:not(:disabled) {
  background: var(--wb-btn-primary-hover);
}

.ch-btn-danger {
  background: transparent;
  color: var(--wb-danger);
  border-color: var(--wb-danger-border);
}

.ch-btn-danger:hover:not(:disabled) {
  background: var(--wb-hover);
}

.ch-delivery-note {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
}

.ch-delivery-note.is-ok {
  color: var(--wb-timer-accent);
}

.ch-delivery-note.is-fail {
  color: var(--wb-danger);
}

.ch-scan {
  display: flex;
  flex-wrap: wrap;
  gap: 20px;
  align-items: flex-start;
}

.ch-scan img {
  width: min(232px, 100%);
  height: auto;
  border: 1px solid var(--wb-border);
  background: #fff;
}

.ch-scan-info p {
  margin: 0 0 12px;
  color: var(--wb-muted);
}

.ch-pin-form {
  display: grid;
  gap: 8px;
  justify-items: start;
}

.ch-pin-form input {
  width: 176px;
  min-height: 40px;
  padding: 8px 12px;
  border: 1px solid var(--wb-border-strong);
  background: var(--wb-surface);
  font-size: 14px;
}

.ch-btn-secondary {
  background: transparent;
  color: var(--wb-ink);
  border-color: var(--wb-border-strong);
}

.ch-btn-secondary:hover:not(:disabled) {
  background: var(--wb-hover);
}

.ch-pairing-box {
  display: grid;
  gap: 12px;
  padding: 14px 16px;
  border: 1px solid var(--wb-accent);
  background: var(--wb-accent-soft);
}

.ch-pairing-detail {
  margin: 0;
  font-family: var(--wb-font-mono);
  font-size: 13px;
  color: var(--wb-ink);
  word-break: break-word;
}

.ch-cred-form {
  display: grid;
  gap: 12px;
}

.ch-cred-row {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 12px;
}

.ch-cred-field {
  display: grid;
  gap: 6px;
}

.ch-cred-field span {
  font-size: 13px;
  font-weight: 600;
  color: var(--wb-ink);
}

.ch-cred-field input {
  width: 100%;
  min-height: 40px;
  padding: 8px 12px;
  border: 1px solid var(--wb-border-strong);
  background: var(--wb-surface);
  font-size: 14px;
}
</style>
