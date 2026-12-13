import * as tasksSchema from '../../../db/schema'
import { triggerTaskReminderTest } from '../../../lib/reminders'

export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store')
  await ensureSqlitePragmas()
  const db = useSqliteDb(tasksSchema)
  return await triggerTaskReminderTest(db, sendChannelMessage)
})
