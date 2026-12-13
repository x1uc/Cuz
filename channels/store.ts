import { chmod } from 'node:fs/promises'
import type { Client } from '@libsql/client'
import { and, asc, desc, eq, isNull, ne } from 'drizzle-orm'
import { integer, primaryKey, sqliteTable, text, unique } from 'drizzle-orm/sqlite-core'
import { ensureSqlitePragmas, getDatabaseUrl, getSqliteClient, useSqliteDb } from '../server/utils/sqlite'
import type { ChannelMessage, MessageChannel } from './types'

const accounts = sqliteTable('channel_accounts', {
  channelId: text('channel_id').primaryKey(),
  accountId: text('account_id').notNull(),
  ownerId: text('owner_id').notNull(),
  configJson: text('config_json').notNull(),
  updatedAt: integer('updated_at').notNull()
})

const settings = sqliteTable('channel_settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull()
})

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
  media: text('media_json', { mode: 'json' }).$type<unknown[]>(),
  replyContext: text('reply_context').notNull(),
  replyText: text('reply_text'),
  processedAt: integer('processed_at')
}, table => [unique().on(table.channelId, table.accountId, table.conversationId, table.externalId)])

const initializedClients = new WeakSet<Client>()

async function hardenLocalDatabasePermissions(client: Client): Promise<void> {
  if (!getDatabaseUrl().startsWith('file:')) return
  const databases = await client.execute('PRAGMA database_list')
  const path = databases.rows.find(row => row.name === 'main')?.file
  if (typeof path !== 'string' || !path) return

  await chmod(path, 0o600)
  for (const suffix of ['-wal', '-shm', '-journal']) {
    await chmod(path + suffix, 0o600).catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
  }
}

async function ensureChannelTables(): Promise<void> {
  await ensureSqlitePragmas()
  const client = getSqliteClient()
  if (initializedClients.has(client)) return

  await client.batch([
    `CREATE TABLE IF NOT EXISTS channel_accounts (
      channel_id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      config_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS channel_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS channel_cursors (
      channel_id TEXT NOT NULL, account_id TEXT NOT NULL, cursor TEXT NOT NULL,
      PRIMARY KEY (channel_id, account_id)
    )`,
    `CREATE TABLE IF NOT EXISTS channel_messages (
      id INTEGER PRIMARY KEY, channel_id TEXT NOT NULL, account_id TEXT NOT NULL,
      external_id TEXT NOT NULL, conversation_id TEXT NOT NULL, sender_id TEXT NOT NULL,
      text TEXT NOT NULL, received_at INTEGER NOT NULL, reply_context TEXT NOT NULL,
      reply_text TEXT, processed_at INTEGER, media_json TEXT,
      UNIQUE (channel_id, account_id, conversation_id, external_id)
    )`,
    `CREATE INDEX IF NOT EXISTS channel_messages_pending
      ON channel_messages (channel_id, account_id, id) WHERE processed_at IS NULL`
  ], 'write')

  const columns = await client.execute('PRAGMA table_info(channel_messages)')
  if (!columns.rows.some(column => column.name === 'media_json')) {
    try {
      await client.execute('ALTER TABLE channel_messages ADD COLUMN media_json TEXT')
    } catch (error) {
      // A concurrent initializer may have added the column first.
      const latest = await client.execute('PRAGMA table_info(channel_messages)')
      if (!latest.rows.some(column => column.name === 'media_json')) throw error
    }
  }
  await hardenLocalDatabasePermissions(client)
  initializedClients.add(client)
}

export interface ChannelAccountRecord {
  channelId: string
  accountId: string
  ownerId: string
  configJson: string
  updatedAt: number
}

export async function openChannelAccountStore() {
  await ensureChannelTables()
  const db = useSqliteDb({ accounts })

  return {
    async get(channelId: string): Promise<ChannelAccountRecord | undefined> {
      const [row] = await db.select().from(accounts).where(eq(accounts.channelId, channelId)).limit(1)
      return row
    },
    async save(record: Omit<ChannelAccountRecord, 'updatedAt'>): Promise<void> {
      const updatedAt = Date.now()
      await db.insert(accounts).values({ ...record, updatedAt }).onConflictDoUpdate({
        target: accounts.channelId,
        set: {
          accountId: record.accountId,
          ownerId: record.ownerId,
          configJson: record.configJson,
          updatedAt
        }
      })
    },
    async delete(channelId: string): Promise<void> {
      await db.delete(accounts).where(eq(accounts.channelId, channelId))
    }
  }
}

const DEFAULT_OUTBOUND_CHANNEL_KEY = 'default_outbound_channel'

export async function openChannelSettingsStore() {
  await ensureChannelTables()
  const db = useSqliteDb({ settings })

  return {
    async getDefaultOutboundChannel(): Promise<string | null> {
      const [row] = await db.select({ value: settings.value })
        .from(settings)
        .where(eq(settings.key, DEFAULT_OUTBOUND_CHANNEL_KEY))
        .limit(1)
      return row?.value ? row.value : null
    },
    async setDefaultOutboundChannel(channelId: string | null): Promise<void> {
      if (channelId === null) {
        await db.delete(settings).where(eq(settings.key, DEFAULT_OUTBOUND_CHANNEL_KEY))
        return
      }
      await db.insert(settings)
        .values({ key: DEFAULT_OUTBOUND_CHANNEL_KEY, value: channelId })
        .onConflictDoUpdate({
          target: settings.key,
          set: { value: channelId }
        })
    }
  }
}

export async function openMessageStore(channel: Pick<MessageChannel, 'id' | 'accountId'>) {
  await ensureChannelTables()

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
      const advance = db.insert(cursors).values({ ...account, cursor }).onConflictDoUpdate({
        target: [cursors.channelId, cursors.accountId],
        set: { cursor }
      })
      if (!batch.length) {
        await advance
        return []
      }
      // Commit the cursor and new rows together without yielding inside a write transaction.
      const [inserted] = await db.batch([
        db.insert(messages).values(batch.map(message => ({ ...message, ...account }))).onConflictDoNothing().returning(),
        advance
      ])
      return inserted.sort((a, b) => a.id - b.id)
    },
    async pending() {
      return db.select().from(messages)
        .where(and(sameAccount, isNull(messages.processedAt))).orderBy(asc(messages.id))
    },
    async saveReply(id: number, replyText: string) {
      await db.update(messages).set({ replyText, media: null }).where(eq(messages.id, id))
    },
    async complete(id: number, replyText: string | null) {
      await db.update(messages).set({ processedAt: Date.now(), replyText }).where(eq(messages.id, id))
    },
    async latestReplyContext(conversationId: string): Promise<string> {
      const [row] = await db.select({ replyContext: messages.replyContext })
        .from(messages)
        .where(and(
          sameAccount,
          eq(messages.conversationId, conversationId),
          ne(messages.replyContext, '')
        ))
        .orderBy(desc(messages.id))
        .limit(1)
      return row?.replyContext ?? ''
    }
  }
}
