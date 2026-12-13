import { existsSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'

function discoverToolLayers(): string[] {
  const toolsRoot = resolve(process.cwd(), 'tools')
  if (!existsSync(toolsRoot)) return []

  return readdirSync(toolsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(resolve(toolsRoot, entry.name, 'tool.manifest.ts')))
    .map((entry) => `./tools/${entry.name}`)
    .sort()
}

// https://nuxt.com/docs/api/configuration/nuxt-config
export default defineNuxtConfig({
  compatibilityDate: '2025-07-15',
  devtools: { enabled: true },
  extends: discoverToolLayers(),
  nitro: {
    externals: {
      traceInclude: [
        resolve('node_modules/silk-wasm/lib/silk.wasm'),
        // libsql loads the platform binding with a computed require().
        ...readdirSync(resolve('node_modules/@libsql'))
          .map(name => resolve('node_modules/@libsql', name, 'index.node'))
          .filter(file => existsSync(file))
      ]
    }
  },
  css: ['~/assets/css/workbench.css'],
  app: {
    head: {
      title: 'Personal Workbench',
      htmlAttrs: { lang: 'zh-CN' },
      script: [
        {
          innerHTML: `(function(){try{var s=localStorage.getItem('wb-theme');var t=(s==='dark'||s==='light')?s:(window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light');document.documentElement.dataset.theme=t;}catch(e){}})();`
        }
      ],
      link: [
        { rel: 'preconnect', href: 'https://fonts.googleapis.com' },
        { rel: 'preconnect', href: 'https://fonts.gstatic.com', crossorigin: '' },
        {
          rel: 'stylesheet',
          href: 'https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;600&family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap'
        }
      ]
    }
  }
})
