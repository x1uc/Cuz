# Nuxt Minimal Starter

## 底层 IM 消息渠道

启动工作台后，在侧栏底部点击「消息渠道」（`/channels`），可绑定**微信**或 **Telegram**：

- **微信**：点击「扫码绑定」，用自己的微信扫码并确认。如果手机显示验证码，在工作台页面输入。微信主动推送依赖最近一次入站消息携带的 `context_token`（长时间未互动可能过期）。
- **Telegram**：填入 `@BotFather` 获取的 Bot Token；可填写已知数字 Chat ID 直接连接，或留空后向 Bot 发送页面显示的 6 位验证码自动配对。支持图文收发及长期稳定的主动定时提醒。

绑定后可随时在页面中发送测试消息、设置默认推送渠道或解除绑定。

绑定后，给微信里的 ClawBot 发一条私聊消息，例如「今天有什么任务？」。工作台会调用内置 Pi 处理这条消息，并把回复发到微信。消息渠道随工作台启动和停止，重启后会自动载入已保存的凭据。处理消息时，工作台会尝试显示微信原生的「对方正在输入」，每 5 秒刷新，直到回复或处理结束。微信会话失效时，在「消息渠道」页面重新扫码即可。

渠道账号凭据、默认推送配置、轮询游标与消息记录统一保存在工作台 SQLite（默认 `data/app.db`）的 `channel_accounts`、`channel_settings`、`channel_cursors` 和 `channel_messages` 表中。

### 模型配置

工作台通过 Pi SDK 调用 OpenAI 兼容的 Chat Completions 接口。首次开发时复制 `.env.example` 为 `.env`，填写 `CUZ_AI_BASE_URL`、`CUZ_AI_MODEL` 和 `CUZ_AI_API_KEY`。示例使用 Magpie 的 MiniMax M4。生产环境可直接注入这三个环境变量，或运行 `node --env-file=.env .output/server/index.mjs`。修改配置后重启工作台，已有会话也使用新模型。

无需安装 Pi CLI。模型和认证由工作台在内存中配置，MCP 运行文件保存在 `data/agent/`，不读取个人的 `~/.pi/agent`。仅启用工作台的 MCP 工具，默认连接同一工作台端口上的 `/api/mcp`，可用 `WORKBENCH_MCP_URL` 覆盖地址。

同一渠道、账号、私聊长期复用 `data/pi-sessions/` 下的 Pi 会话文件。微信接收消息时无需等待 Pi 回复。新消息会中断正在生成的回答，已发起的工具调用会先返回结果。未回复的图片和语音可随本轮一起保存到 Timeline。会话历史包含发送给模型的文字和图片，重启后继续使用。每个渠道账号应只运行一个工作台实例。

### 微信图片和语音

绑定用户可以私聊发送图片、微信语音或常见音频文件。图片会直接交给内置 Pi 中支持图片的模型处理。语音优先采用微信转写，缺少转写时使用本机 `ffmpeg` 和 `whisper-cli` 识别中文，支持最长 5 分钟的音频。每条消息最多处理 8 个附件，单个附件上限 20 MB。

部署本地转写时，将 [Whisper small 量化模型](https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin) 放在 `data/ggml-small-q5_1.bin`，或通过 `WORKBENCH_WHISPER_MODEL` 指定模型路径。临时文件处理后删除。服务端在内存中保留 30 分钟的原附件，方便在同一私聊中追发“把上一张图保存到 Timeline”。服务重启或缓存到期后，若需保存原件，请重发附件。

明确要求发布到时间线时，当前消息的图片和录音自动随博文保存。语音可在时间线中回放、对照转写和下载原文件。微信只提供转写或录音获取失败时，仍可处理文字。

### 插件主动发送消息与扩展新平台

- **工具插件主动发消息**：工作台服务端插件（`tools/*/server/**`）可直接调用 Nitro 自动导入的 `sendChannelMessage({ text, target, dedupeKey })`（定义于 `server/utils/channels.ts`）：
  - `target` 省略或传 `'default'`：发送至用户配置的默认推送渠道（未配置或离线时自动回退到首个已连接渠道）；
  - `target: 'wechat'` 或 `['wechat', 'telegram']`：严格定向发送；
  - `target: 'all'`：并发广播至所有已连接且支持主动推送的渠道。
- 微信任务提醒会先发送文字，再附当天日程图。插件可通过 `sendChannelMessage({ text, image: async () => pngBuffer })` 附图。文字成功但图片失败时，`ok` 为真，`allSucceeded` 为假，具体原因见对应渠道的 `imageError`。
- **扩展飞书 / Telegram / Discord 等平台**：在 `channels/providers/<platform>/` 下实现 `channels/types.ts` 中的 `ChannelDriver`（入站长轮询可复用 `channels/worker.ts`、`channels/store.ts` 与 `channels/pi.ts`），随后在 `channels/registry.ts` 中注册即可自动接入管理页面与主动推送路由。

### 日程图模板

直接用浏览器打开 `tools/tasks/server/lib/dailyAgenda.html` 可预览示例数据并调整 HTML 和 CSS。自动提醒与测试提醒均由 Playwright 加载该模板和本地 `fonts/misans/` 字体，填入当天任务后截取 1200 像素宽的 PNG。部署时从项目根目录运行，保留模板和字体，并安装 Chrome 或 Chromium。可用 `CHROME_PATH` 指定浏览器可执行文件路径。

Look at the [Nuxt documentation](https://nuxt.com/docs/getting-started/introduction) to learn more.

## Setup

Make sure to install dependencies:

```bash
# npm
npm install

# pnpm
pnpm install

# yarn
yarn install

# bun
bun install
```

## Development Server

Start the development server on `http://localhost:3000`:

```bash
# npm
npm run dev

# pnpm
pnpm dev

# yarn
yarn dev

# bun
bun run dev
```

## Production

Build the application for production:

```bash
# npm
npm run build

# pnpm
pnpm build

# yarn
yarn build

# bun
bun run build
```

Locally preview production build:

```bash
# npm
npm run preview

# pnpm
pnpm preview

# yarn
yarn preview

# bun
bun run preview
```

Check out the [deployment documentation](https://nuxt.com/docs/getting-started/deployment) for more information.
