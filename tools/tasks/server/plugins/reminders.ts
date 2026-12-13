import * as tasksSchema from '../db/schema'
import { startTaskReminderPoller } from '../lib/reminders'

export default defineNitroPlugin((nitro) => {
  const poller = startTaskReminderPoller({
    ensureReady: ensureSqlitePragmas,
    getDb: () => useSqliteDb(tasksSchema),
    send: sendChannelMessage,
    intervalMs: 5_000
  })

  nitro.hooks.hook('close', () => poller.close())
})
