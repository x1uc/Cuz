---
tool_id: board
name: 任务看板
route: /tools/board
api_base: /api/board
has_api: true
mcp_tools: [board_create, board_list, board_update, board_archive]
summary: 个人任务看板，支持所属项目（Project）标签、4 档优先级标签（极高 / 高 / 中 / 低）与图片附件，随时记录接的活防遗忘（仅归档不物理删除）。
---

### 何时使用

- **严格触发条件**：仅当用户指令中明确包含 `task`（不区分大小写）时，才可执行任务看板（`board_*`）读取或写入操作；普通聊天或未包含 `task` 关键词的消息，**严禁**调用 `board_*` 工具。
- 当用户消息包含 `task`（例如 `task ...`）且**没有**指定具体 `HH:mm` 提醒时间或每周重复规则时，**必须优先使用本工具（`board_*`）**，不要误放到 `tasks_*`（日程提醒）。
- 优先级分 4 档：`xhigh`（极高）、`high`（高）、`medium`（中，默认）、`low`（低）。如果用户说“不着急 / 低优先级 / 以后再做”，传 `priority: "low"`；如果说“紧急 / 马上 / 极高优先级”，传 `priority: "high"` 或 `"xhigh"`。
- 当用户随任务附带截图/图片（或之后补充发截图）时，使用 `board_create`（会自动附加本轮图片，或通过 `mediaId` 引用历史截图）或 `board_update` 补充图片到已有卡片。
- 当用户想查看当前手头有哪些活、搜某条待办、调整优先级、完成或归档某个看板任务时，使用 `board_list`、`board_update` 或 `board_archive`（看板数据仅软归档，不物理删除）。

### 与「日程提醒 (`tasks`)」的分工边界

- **无具体 `HH:mm` 提醒时间 / 非每周例行**（例如 `task 修登录页样式`、“帮我看下这个 PR”、“记一下周末整理书架”）：用 `board_*`（任务看板）。
- **明确指定了 `HH:mm` 提醒时间或每周重复规则**（例如“明天 09:30 提醒我开会”、“每周一三五 20:00 运动”）：用 `tasks_*`（日程提醒）。

### MCP 工具（优先使用）

接入 `{{BASE_URL}}/api/mcp` 后，可直接调用以下工具：

- `board_create`：新增看板任务（`title`、`project?: string | null`、`notes?`、`priority?: "xhigh" | "high" | "medium" | "low"` 默认 `"medium"`、`status?: "todo" | "done"` 默认 `"todo"`；支持自动附加当前轮次图片或传 `mediaId`，同时返回 `projects` 已有项目列表）。
- `board_list`：查看看板任务（`status?`、`priority?`、`project?`、`includeDone?` 默认 `false`、`includeArchived?` 默认 `false`、`query?` 关键词），未完成任务按优先级降序 + 创建时间升序排列，返回各状态计数 `counts`、已有项目名列表 `projects` 与卡片列表（含 `brd_...` ID、`project` 与 `attachments`）。
- `board_update`：更新标题/所属项目/备注、调整优先级、在 `todo` / `done` 间切换状态、恢复归档（`isArchived: false`），或附加截图（`id: "brd_..."`、`title?`、`project?`、`notes?`、`priority?`、`status?`、`isArchived?`、`mediaId?`、`attachImages?`）。
- `board_archive`：软归档隐藏一条看板任务（`id: "brd_..."`），保留全部数据与图片附件不物理删除。

### HTTP REST 接口（备用）

- `GET {{BASE_URL}}/api/board/items?status=&priority=&project=&q=&includeArchived=`：获取看板卡片列表（含 `project` 与 `attachments`）、统计 `counts` 与项目列表 `projects`
- `POST {{BASE_URL}}/api/board/items`：新增卡片（支持 `application/json` `{ title, project?, notes?, priority?, status? }` 或 `multipart/form-data` 上传 `files` 图片，最多 8 张、单张 ≤ 20MB，支持 PNG/JPEG/GIF/WebP）
- `PATCH {{BASE_URL}}/api/board/items/:id`：修改标题、所属项目、备注、优先级、状态或归档状态 `{ title?, project?, notes?, priority?, status?, isArchived? }`
- `POST {{BASE_URL}}/api/board/items/:id/attachments`：向已有卡片追加图片（`multipart/form-data` 字段 `files`）
- `GET {{BASE_URL}}/api/board/attachments/:id`：读取单张图片二进制内容

### 给 AI 助手的操作约定

- 收到 `task ...` 指令时，结合用户描述、近期历史对话以及 `board_list` 返回的 `projects` 列表（例如「韩国版本」「萝小海」）推断并填写 `project`，优先复用既有项目名保持命名统一；`title` 只保留简洁的具体事项，**不要再把项目名重复写成 `项目名：xxx` 前缀**；补充背景信息放 `notes`，根据语气设置 `priority`。
- 修改、调整所属项目/优先级、补充截图、完成或归档看板任务但不知道 `brd_...` ID 时，先调用 `board_list` 检索匹配卡片，再调用 `board_update`（例如 `project`、`status: "done"`、`priority: "high"` 或补充截图）或 `board_archive`。
