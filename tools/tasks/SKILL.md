---
tool_id: tasks
name: 日程提醒
route: /tools/tasks
api_base: /api/tasks
has_api: true
mcp_tools: [tasks_create, tasks_complete, tasks_cancel, tasks_list]
summary: 周一至周日重复定时提醒模板与指定日期按时提醒任务管理。
---

### 何时使用

- 仅用于**明确带有具体 `HH:mm` 提醒时间**的某天临时日程，或**每周固定星期几重复**的定时提醒模板。
- 如果用户以 `task ...` 开头交代待办，或随口提到“接了一个活 / 记一下别忘了”且**没有**具体 `HH:mm` 提醒时间或每周重复规则，请改用「任务看板 (`board_*`)」，不要写入日程提醒。
- 用户说“某某日程/提醒任务做完了”或“取消/跳过某某提醒任务”时，调用完成或取消接口。

### MCP 工具（优先使用）

接入 `{{BASE_URL}}/api/mcp` 后，可直接调用以下工具：

- `tasks_create`：新增任务
  - 临时任务：传 `title`、`remindTime`（`HH:mm`）、可选 `date`（`YYYY-MM-DD`，默认今天）、可选 `notes`
  - 周模板：传 `title`、`remindTime`（`HH:mm`）、`weekday`（`1`=周一 … `7`=周日）或 `weekdays`（如 `[1,2,3,4,5]`）
- `tasks_complete`：完成任务（传 `id: "tsk_..."`）
- `tasks_cancel`：取消任务（传 `tsk_...` 取消当天实例且不影响下周模板；传 `tpl_...` 停用对应周模板）
- `tasks_list`：查看某天全部任务（默认今天），传 `includeTemplates: true` 可同时查看周一 ~ 周日模板

### HTTP REST 接口（备用）

- `GET {{BASE_URL}}/api/tasks/items?date=YYYY-MM-DD`：获取某天全部任务（自动展开当天周模板）
- `POST {{BASE_URL}}/api/tasks/items`：新增某天临时任务 `{ title, remindTime, taskDate?, notes? }`
- `PATCH {{BASE_URL}}/api/tasks/items/:id`：修改任务或变更状态 `{ status: "pending" | "done" | "cancelled", title?, remindTime?, notes? }`
- `DELETE {{BASE_URL}}/api/tasks/items/:id`：删除任务实例
- `GET / POST {{BASE_URL}}/api/tasks/templates` 与 `PATCH / DELETE {{BASE_URL}}/api/tasks/templates/:id`：管理周一 ~ 周日重复模板

### 给 AI 助手的操作约定

- 如果用户说“把刚才那个任务完成了”但没给 ID，先调用 `tasks_list` 拿到当天任务的 `id`（`tsk_...`），再调用 `tasks_complete` 或 `tasks_cancel`。
- 所有提醒时间均按服务器配置的本地时区（默认 `Asia/Shanghai`）解析，传入 24 小时制 `HH:mm`。
