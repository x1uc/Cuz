import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { createClient, type Client } from '@libsql/client'
import { drizzle, type LibSQLDatabase } from 'drizzle-orm/libsql'

let clientInstance: Client | null = null
let pragmasInitialized = false

export function getDatabaseUrl(): string {
  return process.env.DATABASE_URL || 'file:./data/app.db'
}

function ensureLocalDbDirectory(url: string) {
  if (!url.startsWith('file:')) return
  const rawPath = url.slice('file:'.length)
  if (!rawPath || rawPath === ':memory:') return
  const absPath = resolve(process.cwd(), rawPath)
  mkdirSync(dirname(absPath), { recursive: true })
}

export function getSqliteClient(): Client {
  if (!clientInstance) {
    const url = getDatabaseUrl()
    ensureLocalDbDirectory(url)
    clientInstance = createClient({ url })
  }
  return clientInstance
}

export function resetSqliteClient(): void {
  if (clientInstance) {
    clientInstance.close()
    clientInstance = null
  }
  pragmasInitialized = false
}

export async function ensureSqlitePragmas(): Promise<void> {
  if (pragmasInitialized) return
  const client = getSqliteClient()
  await client.execute('PRAGMA journal_mode = WAL;')
  await client.execute('PRAGMA foreign_keys = ON;')
  await client.execute('PRAGMA busy_timeout = 5000;')
  pragmasInitialized = true
}

export function useSqliteDb<TSchema extends Record<string, unknown>>(
  schema: TSchema
): LibSQLDatabase<TSchema> {
  return drizzle(getSqliteClient(), { schema })
}
