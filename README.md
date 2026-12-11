# Nuxt Minimal Starter

## 微信消息渠道

启动工作台后，在侧栏打开「微信」，点「扫码绑定」。用自己的微信扫码并确认。如果手机显示验证码，在工作台页面输入。

绑定后，给微信里的 ClawBot 发一条私聊文本。工作台会记录消息并回复「已收到」。微信收发随工作台启动和停止，工作台重启后会载入已保存的凭据继续收发。微信会话失效时，在「微信」页面重新扫码。

凭据保存在 `data/wechat/account.json`，权限为 `0600`。消息和轮询游标使用工作台的 SQLite 配置，默认在 `data/app.db`。

在 `channels/worker.ts` 中的 `runChannel` 接受一个消息处理函数。后续 Agent 可以实现该函数并返回回复文本。其他平台的插件实现 `channels/types.ts` 中的 `MessageChannel` 接口即可复用存储和处理流程。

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
