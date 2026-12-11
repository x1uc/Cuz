import { chmod, readFile, rm } from 'node:fs/promises'
import { ensureSqlitePragmas, getDatabaseUrl, getSqliteClient } from '../../../../server/utils/sqlite'
import { accountSchema, type WechatAccount } from './ilink'

async function openCredentialsDb() {
  await ensureSqlitePragmas()
  const db = getSqliteClient()
  if (getDatabaseUrl().startsWith('file:')) {
    const databases = await db.execute('PRAGMA database_list')
    const path = databases.rows.find(row => row.name === 'main')?.file
    if (typeof path === 'string' && path) {
      await chmod(path, 0o600)
      for (const suffix of ['-wal', '-shm', '-journal']) {
        await chmod(path + suffix, 0o600).catch(error => {
          if (error.code !== 'ENOENT') throw error
        })
      }
    }
  }
  await db.execute(`
    CREATE TABLE IF NOT EXISTS wechat_credentials (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      account_id TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      token TEXT NOT NULL,
      origin TEXT NOT NULL
    )
  `)
  return db
}

async function storedAccount(db: ReturnType<typeof getSqliteClient>): Promise<WechatAccount | undefined> {
  const { rows: [row] } = await db.execute(`
    SELECT account_id AS accountId, owner_id AS ownerId, token, origin
    FROM wechat_credentials WHERE id = 1
  `)
  if (!row) return undefined
  const result = accountSchema.safeParse(row)
  if (!result.success) throw new Error('数据库中的微信凭据格式无效，请重新扫码绑定。')
  return result.data
}

function readLegacy(path: string) {
  return readFile(path, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return undefined
    throw error
  })
}

export async function loadWechatAccount(legacyPath: string): Promise<WechatAccount | undefined> {
  const db = await openCredentialsDb()
  const existing = await storedAccount(db)
  const raw = await readLegacy(legacyPath)
  if (raw === undefined) return existing

  let legacy: WechatAccount
  try {
    legacy = accountSchema.parse(JSON.parse(raw))
  } catch {
    if (existing) return existing
    throw new Error('旧的微信凭据文件格式无效，请重新扫码绑定。')
  }

  // A newer binding in SQLite takes precedence over a legacy file.
  if (!existing) {
    await db.execute({
      sql: 'INSERT OR IGNORE INTO wechat_credentials VALUES (1, ?, ?, ?, ?)',
      args: [legacy.accountId, legacy.ownerId, legacy.token, legacy.origin]
    })
  }
  const saved = await storedAccount(db)
  if (!saved) throw new Error('微信凭据迁移失败，旧文件已保留。')

  if (JSON.stringify(saved) === JSON.stringify(legacy)) {
    try {
      if (await readLegacy(legacyPath) === raw) await rm(legacyPath, { force: true })
    } catch {
      console.warn('[wechat] SQLite 凭据已保存，旧凭据文件清理失败。')
    }
  }
  return saved
}

export async function saveWechatAccount(account: WechatAccount) {
  const db = await openCredentialsDb()
  await db.execute({
    sql: `INSERT INTO wechat_credentials (id, account_id, owner_id, token, origin) VALUES (1, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET account_id = excluded.account_id, owner_id = excluded.owner_id,
        token = excluded.token, origin = excluded.origin`,
    args: [account.accountId, account.ownerId, account.token, account.origin]
  })
}
