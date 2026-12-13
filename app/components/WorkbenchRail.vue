<script setup lang="ts">
import { DISCOVERED_TOOLS } from '~/utils/discoverTools'
import type { ToolManifest } from '~/types/tool'

const route = useRoute()
const router = useRouter()
const { isDark, initTheme, toggleTheme } = useTheme()

const liveStates = Object.fromEntries(
  DISCOVERED_TOOLS
    .filter((tool) => Boolean(tool.liveStateKey))
    .map((tool) => [tool.id, useState<boolean>(tool.liveStateKey!, () => false)])
)

const isToolActive = (tool: ToolManifest) => {
  return route.path === tool.route || route.path.startsWith(`${tool.route}/`)
}

const isChannelsActive = computed(() => {
  return route.path === '/channels' || route.path.startsWith('/channels/')
})

const isToolLive = (tool: ToolManifest) => {
  return Boolean(liveStates[tool.id]?.value)
}

const onKeydown = (event: KeyboardEvent) => {
  if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  const index = Number(event.key) - 1
  if (Number.isNaN(index) || index < 0 || index >= DISCOVERED_TOOLS.length) return
  const targetTool = DISCOVERED_TOOLS[index]
  if (!targetTool) return
  event.preventDefault()
  router.push(targetTool.route)
}

onMounted(() => {
  initTheme()
  window.addEventListener('keydown', onKeydown)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <aside class="wb-rail" aria-label="工具切换栏">
    <div class="wb-rail-brand" title="Personal Workbench">
      <svg viewBox="0 0 24 24" width="20" height="20" fill="none" aria-hidden="true">
        <rect x="3" y="3" width="8" height="8" fill="currentColor" />
        <rect x="13" y="3" width="8" height="8" fill="currentColor" fill-opacity="0.28" />
        <rect x="3" y="13" width="8" height="8" fill="currentColor" fill-opacity="0.28" />
        <rect x="13" y="13" width="8" height="8" fill="var(--wb-accent)" />
      </svg>
    </div>

    <nav class="wb-rail-nav" aria-label="已安装工具">
      <NuxtLink
        v-for="(tool, index) in DISCOVERED_TOOLS"
        :key="tool.id"
        :to="tool.route"
        class="wb-avatar-link"
        :class="{ 'is-active': isToolActive(tool) }"
        :aria-label="tool.name"
        :aria-current="isToolActive(tool) ? 'page' : undefined"
      >
        <span class="wb-active-bar" aria-hidden="true" />

        <span
          class="wb-avatar"
          :style="{
            backgroundColor: tool.avatar.bg,
            color: tool.avatar.fg
          }"
        >
          <img
            v-if="tool.avatar.imageUrl"
            :src="tool.avatar.imageUrl"
            :alt="tool.name"
            class="wb-avatar-img"
          >
          <svg
            v-else-if="tool.avatar.icon && tool.avatar.icon.length > 0"
            viewBox="0 0 24 24"
            width="19"
            height="19"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="square"
            stroke-linejoin="miter"
            aria-hidden="true"
          >
            <component
              :is="shape.tag"
              v-for="(shape, sIdx) in tool.avatar.icon"
              :key="sIdx"
              v-bind="shape.attrs"
            />
          </svg>
          <span v-else class="wb-avatar-monogram">
            {{ tool.avatar.monogram || tool.name.slice(0, 2) }}
          </span>

          <span
            v-if="isToolLive(tool)"
            class="wb-live-dot"
            title="运行中"
          />
        </span>

        <span class="wb-tooltip" role="tooltip">
          <span class="wb-tooltip-name">{{ tool.name }}</span>
          <kbd class="wb-tooltip-key">Alt {{ index + 1 }}</kbd>
        </span>
      </NuxtLink>
    </nav>

    <div class="wb-rail-footer">
      <NuxtLink
        to="/channels"
        class="wb-system-btn"
        :class="{ 'is-active': isChannelsActive }"
        aria-label="消息渠道"
        :aria-current="isChannelsActive ? 'page' : undefined"
      >
        <svg
          viewBox="0 0 24 24"
          width="17"
          height="17"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="square"
          stroke-linejoin="miter"
          aria-hidden="true"
        >
          <path d="M4 5h16v11H9l-5 4V5Z" />
          <path d="M8 10h8" />
        </svg>

        <span class="wb-tooltip" role="tooltip">
          <span class="wb-tooltip-name">消息渠道</span>
        </span>
      </NuxtLink>

      <button
        type="button"
        class="wb-theme-btn"
        :aria-label="isDark ? '切换到亮色模式' : '切换到暗色模式'"
        @click="toggleTheme"
      >
        <svg
          v-if="isDark"
          viewBox="0 0 24 24"
          width="17"
          height="17"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="square"
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2" />
          <path d="M12 20v2" />
          <path d="m4.93 4.93 1.41 1.41" />
          <path d="m17.66 17.66 1.41 1.41" />
          <path d="M2 12h2" />
          <path d="M20 12h2" />
          <path d="m6.34 17.66-1.41 1.41" />
          <path d="m19.07 4.93-1.41 1.41" />
        </svg>
        <svg
          v-else
          viewBox="0 0 24 24"
          width="17"
          height="17"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="square"
          aria-hidden="true"
        >
          <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
        </svg>

        <span class="wb-tooltip" role="tooltip">
          <span class="wb-tooltip-name">{{ isDark ? '切换亮色' : '切换暗色' }}</span>
        </span>
      </button>
    </div>
  </aside>
</template>

<style scoped>
.wb-rail {
  width: var(--wb-rail-width);
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 14px 0;
  background: var(--wb-canvas);
  border-right: 1px solid var(--wb-border);
  user-select: none;
  position: relative;
  z-index: 20;
}

.wb-rail-brand {
  width: 40px;
  height: 40px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--wb-ink);
  margin-bottom: 16px;
}

.wb-rail-nav {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  width: 100%;
  flex: 1;
}

.wb-avatar-link {
  position: relative;
  width: 100%;
  height: 46px;
  display: flex;
  align-items: center;
  justify-content: center;
  text-decoration: none;
}

.wb-active-bar {
  position: absolute;
  left: 0;
  width: 3px;
  height: 0;
  background: var(--wb-accent);
  transition: height 140ms ease;
}

.wb-avatar-link.is-active .wb-active-bar {
  height: 28px;
}

.wb-avatar {
  position: relative;
  width: 40px;
  height: 40px;
  border-radius: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px solid transparent;
  transition: opacity 120ms ease, outline-color 120ms ease;
}

.wb-avatar-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.wb-avatar-monogram {
  font-family: var(--wb-font-mono);
  font-size: 12px;
  font-weight: 700;
}

.wb-avatar-link:not(.is-active) .wb-avatar {
  opacity: 0.78;
}

.wb-avatar-link:hover .wb-avatar {
  opacity: 1;
}

.wb-avatar-link.is-active .wb-avatar {
  opacity: 1;
  outline: 2px solid var(--wb-ink);
  outline-offset: 2px;
}

.wb-live-dot {
  position: absolute;
  top: -3px;
  right: -3px;
  width: 9px;
  height: 9px;
  border-radius: 0;
  background: #22A06B;
  border: 2px solid var(--wb-canvas);
}

.wb-tooltip {
  position: absolute;
  left: calc(100% + 6px);
  top: 50%;
  transform: translateY(-50%);
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 5px 10px;
  border-radius: 0;
  background: var(--wb-tooltip-bg);
  color: var(--wb-tooltip-fg);
  border: 1px solid var(--wb-border);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  pointer-events: none;
  opacity: 0;
  transition: opacity 100ms ease;
}

.wb-tooltip-key {
  font-family: var(--wb-font-mono);
  font-size: 11px;
  padding: 1px 5px;
  border-radius: 0;
  background: var(--wb-tooltip-key-bg);
  color: var(--wb-tooltip-fg);
}

.wb-avatar-link:hover .wb-tooltip,
.wb-avatar-link:focus-visible .wb-tooltip,
.wb-system-btn:hover .wb-tooltip,
.wb-system-btn:focus-visible .wb-tooltip,
.wb-theme-btn:hover .wb-tooltip,
.wb-theme-btn:focus-visible .wb-tooltip {
  opacity: 1;
}

.wb-rail-footer {
  padding-top: 12px;
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}

.wb-system-btn,
.wb-theme-btn {
  position: relative;
  width: 38px;
  height: 38px;
  border-radius: 0;
  border: 1px solid var(--wb-border);
  background: var(--wb-surface);
  color: var(--wb-muted);
  text-decoration: none;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: color 120ms ease, border-color 120ms ease, background-color 120ms ease;
}

.wb-system-btn:hover,
.wb-theme-btn:hover {
  color: var(--wb-ink);
  border-color: var(--wb-border-strong);
  background: var(--wb-hover);
}

.wb-system-btn.is-active {
  color: var(--wb-ink);
  border-color: var(--wb-ink);
  background: var(--wb-hover);
}

@media (max-width: 720px) {
  .wb-rail {
    width: 100%;
    height: 60px;
    flex-direction: row;
    padding: 0 12px;
    border-right: none;
    border-top: 1px solid var(--wb-border);
    order: 2;
  }

  .wb-rail-brand,
  .wb-tooltip {
    display: none;
  }

  .wb-rail-nav {
    flex-direction: row;
    justify-content: space-around;
    gap: 8px;
  }

  .wb-rail-footer {
    width: auto;
    flex-direction: row;
    gap: 8px;
    padding-top: 0;
    padding-left: 8px;
  }

  .wb-avatar-link {
    width: 52px;
    height: 52px;
  }

  .wb-active-bar {
    left: 50%;
    top: 0;
    transform: translateX(-50%);
    width: 0;
    height: 3px;
    transition: width 140ms ease;
  }

  .wb-avatar-link.is-active .wb-active-bar {
    width: 28px;
    height: 3px;
  }
}
</style>
