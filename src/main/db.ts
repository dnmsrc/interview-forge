import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { app } from 'electron'
import { DDL_STATEMENTS, MIGRATION_STATEMENTS, SCHEMA_VERSION } from '../shared/schema.mjs'
import { seedDatabase } from '../../scripts/seed-core.mjs'

/**
 * 数据目录优先级：FORGE_DATA_DIR 环境变量 > 项目内 data/（开发便携模式） > userData
 * 便携模式让题库与进度可以整目录拷走备份，也方便脚本直接读。
 */
export function resolveDataDir(): string {
  if (process.env.FORGE_DATA_DIR) return resolve(process.env.FORGE_DATA_DIR)
  if (!app.isPackaged) return resolve(join(__dirname, '../../data'))
  return join(app.getPath('userData'), 'forge-data')
}

export function contentRoot(): string {
  // 打包后 content 目录作为 extraResources 随包发布
  const base = app.isPackaged ? join(process.resourcesPath, 'content') : resolve(join(__dirname, '../../content'))
  return base
}

let _db: DatabaseSync | null = null
export let seedStats: any = null

/**
 * 上次初始化失败的原因。db() 报错时用它，而不是永远只说「数据库尚未初始化」——
 * 那句话对用户等于「坏了」，说不出该干什么。真正可操作的是「另一个窗口占着库」。
 */
let _dbFailReason = ''
export function dbFailReason(): string { return _dbFailReason }
export function setDbFailReason(reason: string) { _dbFailReason = reason }

/** 全部业务表（重建缓存时按依赖倒序 drop） */
/**
 * 两类表必须分开处理，否则每次升 schema 就把用户的学习数据一起清空：
 * - DERIVED：content/ 的派生缓存，随时可 DROP + 重新 seed（nodes/edges/questions/版本快照）。
 * - USER：用户与 AI 产生的真实数据，DROP 就等于丢进度/丢已花钱生成的内容，
 *   只能用 MIGRATION_STATEMENTS 加列演进（attempts、srs、node_mastery、knowledge 系列、ai_explain 等）。
 */
const DERIVED_TABLES = ['questions', 'edges', 'nodes', 'bank_versions', 'dirty_reports', 'question_index']
const USER_TABLES = ['attempts', 'srs', 'node_mastery', 'exam_questions', 'exams', 'checkins',
  'placement', 'placement_session', 'placement_turn', 'settings', 'meta', 'ai_log', 'knowledge', 'knowledge_fts', 'knowledge_sources', 'ai_explain',
  'game_stats', 'game_badges', 'game_events']

/** 逐条执行加列迁移；重复执行时 SQLite 抛 duplicate column，只容忍这一种，其余照报错 */
function runMigrations(db: DatabaseSync) {
  let added = 0
  for (const stmt of MIGRATION_STATEMENTS) {
    try { db.exec(stmt); added++ } catch (e: any) {
      if (!/duplicate column name/i.test(String(e?.message))) throw e
    }
  }
  if (added) console.warn(`[db] 已补齐 ${added} 个新增列`)
}

export function initDatabase(dir = resolveDataDir()) {
  mkdirSync(dir, { recursive: true })
  const db = new DatabaseSync(join(dir, 'app.db'))
  // busy_timeout 必须是第一条 PRAGMA：它管的是「撞到别的连接持锁时等多久」。
  // 之前它和 journal_mode 写在同一个 exec 里、排在 WAL 后面，于是 WAL 切换需要独占锁时
  // 用的还是默认的 0 等待，另一个实例正开着库就立刻抛 database is locked，
  // 整个 initDatabase 失败 → 应用在没有数据库的状态下起了窗口（每个页面都报「数据库尚未初始化」）。
  db.exec(`PRAGMA busy_timeout=2500`)
  /**
   * 先单独拿一次写锁做探测：拿不到就立刻抛，交给 bootDatabase 等一会儿再来。
   *
   * 不这么做的话，下面的 DDL 有几十条，**每条都会各自等满 busy_timeout** ——
   * 实测另一个实例持锁时主进程被同步卡了 91 秒，期间界面完全无响应（连 CDP 都连不上），
   * 比干脆报错更糟。探测让「等锁」只发生一次。
   */
  try {
    db.exec(`BEGIN IMMEDIATE`)
    db.exec(`ROLLBACK`)
  } catch (e) {
    try { db.close() } catch { /* 关不掉也不能拖垮启动流程 */ }
    throw e
  }
  try {
    db.exec(`PRAGMA journal_mode=WAL`)
  } catch (e: any) {
    // WAL 只是并发与吞吐的选择，不是能不能打开库的前提：切不过去（文件系统不支持 / 别的连接
    // 正持有临时独占锁）就退回默认日志模式继续用，不能因此让整个应用起不来。
    console.warn(`[db] journal_mode=WAL 未生效，沿用默认模式：${String(e?.message ?? e)}`)
  }
  db.exec(`PRAGMA foreign_keys=ON`)

  // 结构版本校验：只有 content/ 的派生缓存在版本对不上时整表重建（seed 会重灌），
  // 用户数据表一律保留并走 ALTER 迁移。之前这里是"版本不符就 DROP 全库"，
  // 结果是加一张新表就把用户的答题记录、间隔重复与掌握度全部清零。
  let oldVersion: string | undefined
  try {
    oldVersion = (db.prepare(`SELECT value FROM meta WHERE key='schema_version'`).get() as { value: string } | undefined)?.value
  } catch { /* 首次运行，还没有 meta */ }
  for (const stmt of DDL_STATEMENTS) db.exec(stmt)
  if (oldVersion && oldVersion !== String(SCHEMA_VERSION)) {
    console.warn(`[db] schema_version ${oldVersion} → ${SCHEMA_VERSION}：重建派生缓存表（用户数据保留）`)
    db.exec('PRAGMA foreign_keys=OFF')
    // FTS 虚拟表要先于主表删除，触发器也一并清掉，避免 external-content 索引悬空
    db.exec(`DROP TABLE IF EXISTS knowledge_fts`)
    db.exec(`DROP TABLE IF EXISTS question_fts`)
    for (const t of DERIVED_TABLES) db.exec(`DROP TABLE IF EXISTS ${t}`)
    for (const stmt of DDL_STATEMENTS) db.exec(stmt)
    db.exec('PRAGMA foreign_keys=ON; VACUUM;')
  }
  runMigrations(db)
  db.prepare(`INSERT INTO meta(key,value) VALUES('schema_version',?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value`).run(String(SCHEMA_VERSION))

  const qCount = (db.prepare(`SELECT COUNT(*) n FROM questions`).get() as { n: number }).n
  const needSeed = qCount === 0 || process.env.FORGE_RESEED === '1'
  if (needSeed && existsSync(contentRoot())) {
    try { seedStats = seedDatabase(db, contentRoot(), { log: (m: string) => console.warn('[seed]', m) }) } catch (e: any) {
      console.error('[seed] 导入失败：', e.message)
      seedStats = { error: e.message }
    }
  }
  _db = db
  _dbFailReason = ''
  return db
}

export function db(): DatabaseSync {
  if (!_db) throw new Error(_dbFailReason || '数据库尚未初始化')
  return _db
}

/** 库是否已经可用。启动失败后界面据它决定要不要挂那条失败横幅。 */
export function dbReady(): boolean { return _db != null }

/** 同步等 ms 毫秒。initDatabase 是同步的，重试之间不能用 await（库没就绪时窗口不该先起来）。 */
async function sleep(ms: number) { return new Promise<void>((r) => setTimeout(r, ms)) }

/**
 * 带重试的启动初始化。撞锁是**暂时**的（另一个实例正处在迁移 / seed 的写事务里），
 * 等一等就会放开；损坏、没权限之类再等多少次都一样，立刻放弃。
 *
 * 为什么是 async 而不是同步等：原先用 Atomics.wait 在主线程睡，实测在 Electron 里
 * **根本不阻塞**（4 次重试挤在 43ms 内跑完，等待完全没生效），而在别的环境又会把主线程
 * 堵死。改成 await 后窗口的创建本来就排在它之后，同样保证「库没好，窗口不建」。
 *
 * 返回结构里带每一次的原始报错：日志要能看出「试了几次、每次为什么」，
 * 否则下次再出问题又只剩一句「数据库尚未初始化」。
 */
export async function bootDatabase(attempts = 4, waitMs = 800): Promise<{
  ok: boolean; reason: string; tries: { n: number; error: string }[]; attempts: number
}> {
  const tries: { n: number; error: string }[] = []
  let err = ''
  for (let i = 1; i <= attempts; i++) {
    try {
      initDatabase()
      _dbFailReason = ''
      return { ok: true, reason: '', tries, attempts }
    } catch (e: any) {
      err = String(e?.message ?? e)
      tries.push({ n: i, error: err })
      if (!/locked|busy/i.test(err) || i === attempts) break
      await sleep(waitMs)
    }
  }
  _dbFailReason = describeDbError(err)
  return { ok: false, reason: _dbFailReason, tries, attempts }
}

/**
 * 把 SQLite / 文件系统的原始报错翻成「用户能照着做」的一句话。
 * 界面上直接展示这句话：只说「数据库尚未初始化」等于告诉用户「坏了」，却没说干什么。
 */
export function describeDbError(raw: string): string {
  const s = String(raw || '').trim()
  if (/locked|busy/i.test(s)) {
    return '数据库正被另一个窗口占用（data/app.db）。请先关掉其他窗口，再点重试。'
  }
  if (/EACCES|EPERM|permission denied/i.test(s)) {
    return `数据目录没有写权限（data/）：${s}`
  }
  if (/malformed|corrupt|not a database/i.test(s)) {
    return `数据库文件已损坏，需要从 data/ 里的备份恢复：${s}`
  }
  if (/ENOENT|no such file/i.test(s)) {
    return `数据目录不存在或不可写：${s}`
  }
  // 路径中间被一个文件占住了（比如把 data 目录指到某个文件的下面）：这句英文对用户没意义，
  // 要直接说「那个位置是个文件、不是目录」，并指出是哪个路径
  if (/ENOTDIR|not a directory/i.test(s)) {
    const p = /'([^']+)'/.exec(s)?.[1] ?? ''
    return `数据目录的路径被一个文件占住了${p ? `（${p}）` : ''}，它应该是目录。请换一个可写的位置。`
  }
  return `数据库打不开：${s || '未知原因'}`
}

export function reloadContent() {
  const stats = seedDatabase(db(), contentRoot(), { replace: true, log: (m: string) => console.warn('[seed]', m) })
  seedStats = stats
  return stats
}

export const all = <T = any>(sql: string, params: unknown[] = []): T[] =>
  db().prepare(sql).all(...(params as any[])) as T[]
export const get = <T = any>(sql: string, params: unknown[] = []): T | undefined =>
  db().prepare(sql).get(...(params as any[])) as T | undefined
export const run = (sql: string, params: unknown[] = []) =>
  db().prepare(sql).run(...(params as any[]))
export function tx<T>(fn: () => T): T {
  db().exec('BEGIN')
  try { const r = fn(); db().exec('COMMIT'); return r } catch (e) { db().exec('ROLLBACK'); throw e }
}

export function settingGet<T = any>(key: string, fallback?: T): T | undefined {
  const row = get<{ value: string }>(`SELECT value FROM settings WHERE key=?`, [key])
  if (!row) return fallback
  try { return JSON.parse(row.value) as T } catch { return fallback }
}
export function settingSet(key: string, value: unknown) {
  run(`INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`,
    [key, JSON.stringify(value)])
}
