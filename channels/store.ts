import { and, asc, eq, isNull } from 'drizzle-orm'
import { integer, primaryKey, sqliteTable, text, unique } from 'drizzle-orm/sqlite-core'
import { ensureSqlitePragmas, getSqliteClient, useSqliteDb } from '../server/utils/sqlite'
import type { ChannelMessage, MessageChannel } from './types'

const cursors = sqliteTable('channel_cursors', {
  channelId: text('channel_id').notNull(),
  accountId: text('account_id').notNull(),
  cursor: text('cursor').notNull()
}, table => [primaryKey({ columns: [table.channelId, table.accountId] })])

const messages = sqliteTable('channel_messages', {
  id: integer('id').primaryKey(),
  channelId: text('channel_id').notNull(),
  accountId: text('account_id').notNull(),
  externalId: text('external_id').notNull(),
  conversationId: text('conversation_id').notNull(),
  senderId: text('sender_id').notNull(),
  text: text('text').notNull(),
  receivedAt: integer('received_at').notNull(),
  replyContext: text('reply_context').notNull(),
  replyText: text('reply_text'),
  processedAt: integer('processed_at')
}, table => [unique().on(table.channelId, table.accountId, table.conversationId, table.externalId)])

export async function openMessageStore(channel: Pick<MessageChannel, 'id' | 'accountId'>) {
  await ensureSqlitePragmas()
  await getSqliteClient().batch([
    `CREATE TABLE IF NOT EXISTS channel_cursors (
      channel_id TEXT NOT NULL, account_id TEXT NOT NULL, cursor TEXT NOT NULL,
      PRIMARY KEY (channel_id, account_id)
    )`,
    `CREATE TABLE IF NOT EXISTS channel_messages (
      id INTEGER PRIMARY KEY, channel_id TEXT NOT NULL, account_id TEXT NOT NULL,
      external_id TEXT NOT NULL, conversation_id TEXT NOT NULL, sender_id TEXT NOT NULL,
      text TEXT NOT NULL, received_at INTEGER NOT NULL, reply_context TEXT NOT NULL,
      reply_text TEXT, processed_at INTEGER,
      UNIQUE (channel_id, account_id, conversation_id, external_id)
    )`,
    `CREATE INDEX IF NOT EXISTS channel_messages_pending
      ON channel_messages (channel_id, account_id, id) WHERE processed_at IS NULL`
  ], 'write')

  const db = useSqliteDb({ cursors, messages })
  const account = { channelId: channel.id, accountId: channel.accountId }
  const sameCursor = and(eq(cursors.channelId, account.channelId), eq(cursors.accountId, account.accountId))
  const sameAccount = and(eq(messages.channelId, account.channelId), eq(messages.accountId, account.accountId))

  return {
    async cursor() {
      const [row] = await db.select({ cursor: cursors.cursor }).from(cursors).where(sameCursor)
      return row?.cursor ?? ''
    },
    async ingest(batch: ChannelMessage[], cursor: string) {
      await db.transaction(async tx => {
        for (const message of batch) {
          await tx.insert(messages).values({ ...message, ...account }).onConflictDoNothing()
        }
        await tx.insert(cursors).values({ ...account, cursor }).onConflictDoUpdate({
          target: [cursors.channelId, cursors.accountId],
          set: { cursor }
        })
      })
    },
    async nextPending() {
      const [row] = await db.select().from(messages)
        .where(and(sameAccount, isNull(messages.processedAt))).orderBy(asc(messages.id)).limit(1)
      return row
    },
    async saveReply(id: number, replyText: string) {
      await db.update(messages).set({ replyText }).where(eq(messages.id, id))
    },
    async complete(id: number, replyText: string | null) {
      await db.update(messages).set({ processedAt: Date.now(), replyText }).where(eq(messages.id, id))
    }
  }
}
