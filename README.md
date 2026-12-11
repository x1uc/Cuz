# Nuxt Minimal Starter

## 微信消息渠道

启动工作台后，在侧栏打开「微信」，点「扫码绑定」。用自己的微信扫码并确认。如果手机显示验证码，在工作台页面输入。

绑定后，给微信里的 ClawBot 发一条私聊消息，例如「今天有什么任务？」。工作台会启动 Pi 的非交互模式处理这条消息，并把回复发到微信。微信收发随工作台启动和停止，重启后会自动载入已保存的凭据。微信会话失效时，在「微信」页面重新扫码。

微信凭据保存在工作台 SQLite 的 `wechat_credentials` 表。消息、轮询游标和凭据默认都在 `data/app.db`。工作台启动时会自动迁移旧版凭据文件，并在确认数据库记录一致后清理旧文件。

运行工作台的用户需要安装支持内置 MCP 的 Pi，并配置默认模型及其认证。工作台优先使用 `~/.local/bin/pi`，也支持从 `PATH` 查找，或通过 `WORKBENCH_PI_EXECUTABLE` 指定。Pi 默认连接同一工作台端口上的 `/api/mcp`，可以用 `WORKBENCH_MCP_URL` 覆盖地址。每条消息启动一次 Pi，并仅启用工作台的 MCP 工具。

其他聊天渠道可以实现 `channels/types.ts` 中的 `MessageChannel`，复用消息存储和 Pi 处理函数。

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
