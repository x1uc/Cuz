<script setup lang="ts">
import type { WechatStatus } from '../../../shared/status'

useHead({ title: '微信 - Workbench' })

const status = ref<WechatStatus>()
const pending = ref(false)
const requestError = ref('')
const pin = ref('')
const controller = new AbortController()
let timer: ReturnType<typeof setTimeout> | undefined
let actionVersion = 0

async function refresh() {
  const version = actionVersion
  try {
    if (!pending.value) {
      const current = await $fetch<WechatStatus>('/api/wechat', { signal: controller.signal })
      if (version === actionVersion && !controller.signal.aborted) {
        status.value = current
        requestError.value = ''
      }
    }
  } catch {
    if (version === actionVersion && !controller.signal.aborted) requestError.value = '暂时无法读取微信状态，正在重试。'
  } finally {
    if (!controller.signal.aborted) {
      timer = setTimeout(refresh, status.value?.state === 'binding' ? 1200 : 5000)
    }
  }
}

async function send(action: { action: 'bind' } | { action: 'pin'; pin: string }) {
  if (pending.value) return
  pending.value = true
  actionVersion++
  requestError.value = ''
  try {
    status.value = await $fetch<WechatStatus>('/api/wechat', {
      method: 'POST',
      headers: { 'x-workbench-request': 'wechat' },
      body: action,
      signal: controller.signal
    })
    pin.value = ''
  } catch {
    if (!controller.signal.aborted) requestError.value = '操作未完成，请稍后重试。'
  } finally {
    pending.value = false
  }
}

onMounted(refresh)
onBeforeUnmount(() => {
  controller.abort()
  clearTimeout(timer)
})
</script>

<template>
  <section class="wechat-page" aria-labelledby="wechat-heading">
    <div class="wechat-content">
      <h1 id="wechat-heading">微信</h1>
      <p v-if="!status && !requestError" role="status">正在读取连接状态…</p>
      <p v-if="requestError" class="wechat-error" role="alert">{{ requestError }}</p>

      <template v-if="status?.state === 'bound'">
        <p class="wechat-connected" role="status">已绑定</p>
        <p>给微信里的 ClawBot 发一条私聊消息，工作台会回复「已收到」。</p>
      </template>

      <template v-else-if="status?.state === 'binding'">
        <div v-if="status.qrImage" class="wechat-scan">
          <img :src="status.qrImage" width="232" height="232" alt="微信 ClawBot 绑定二维码">
          <div>
            <p>打开微信，扫描二维码并确认绑定。</p>
            <form v-if="status.needsPin" class="wechat-pin" @submit.prevent="send({ action: 'pin', pin })">
              <label for="wechat-pin">微信显示的验证码</label>
              <input id="wechat-pin" v-model.trim="pin" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{1,12}" maxlength="12" required>
              <button type="submit" :disabled="pending">确认验证码</button>
            </form>
          </div>
        </div>
        <p v-else role="status">正在生成二维码…</p>
      </template>

      <template v-else-if="status">
        <p v-if="status.state === 'error'" class="wechat-error" role="alert">{{ status.message }}</p>
        <p v-else>绑定微信 ClawBot，在微信里向工作台发消息。</p>
        <button type="button" :disabled="pending" @click="send({ action: 'bind' })">
          {{ pending ? '正在连接…' : '扫码绑定' }}
        </button>
      </template>
    </div>
  </section>
</template>

<style scoped>
.wechat-page {
  flex: 1;
  min-height: 0;
  overflow: auto;
}

.wechat-content {
  max-width: 720px;
  padding: 36px clamp(20px, 5vw, 56px);
}

h1 {
  margin: 0 0 20px;
  font-size: 26px;
}

p {
  margin: 0 0 16px;
  color: var(--wb-muted);
}

.wechat-connected {
  color: var(--wb-timer-accent);
  font-weight: 700;
}

.wechat-error {
  color: var(--wb-danger);
}

.wechat-scan {
  display: flex;
  flex-wrap: wrap;
  gap: 20px;
  align-items: flex-start;
}

.wechat-scan img {
  width: min(232px, 100%);
  height: auto;
  border: 1px solid var(--wb-border);
  background: #fff;
}

.wechat-pin {
  display: grid;
  gap: 8px;
  justify-items: start;
}

button, input {
  min-height: 42px;
  padding: 8px 14px;
  font-size: 14px;
}

button {
  border: 1px solid transparent;
  background: var(--wb-btn-primary-bg);
  color: var(--wb-btn-primary-fg);
  font-weight: 700;
}

button:disabled {
  opacity: 0.65;
  cursor: wait;
}

input {
  width: 176px;
  border: 1px solid var(--wb-border-strong);
  background: var(--wb-surface);
}
</style>
