#!/usr/bin/env node
/**
 * 「用时 / 已通过」两列迁移的自检（不需要起实例、不碰渲染层）。
 *
 * 为什么可以离线验：这两列只靠 initDatabase 里的 DDL + MIGRATION_STATEMENTS 补齐，
 * 全是纯 SQL，不依赖 Electron。先在临时副本上连跑两遍证明「已有库重复执行不报错」，
 * 再对真实 data/app.db 跑同一组语句（应用下次启动本来也会跑）并断言列已存在。
 *
 * 用法：QA_QUIET=1 node scripts/qa/t-adaptive.mjs
 */
import { DatabaseSync } from 'node:sqlite'
import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DDL_STATEMENTS, MIGRATION_STATEMENTS } from '../../src/shared/schema.mjs'

const root = join(import.meta.dirname, '..', '..')
const dataDir = join(root, 'data')
const realDb = join(dataDir, 'app.db')
const workDir = join(dataDir, 'qa', 't-adaptive')
const copyDb = join(workDir, 'app-copy.db')

let failed = 0
function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`)
  if (!ok) failed++
}

/** 主进程 runMigrations 的同口径实现：重复列容忍，其余错误照抛 */
function migrate(db) {
  for (const stmt of DDL_STATEMENTS) db.exec(stmt)
  let added = 0
  for (const stmt of MIGRATION_STATEMENTS) {
    try { db.exec(stmt); added++ } catch (e) {
      if (!/duplicate column name/i.test(String(e?.message))) throw e
    }
  }
  return added
}

function columns(db, table) {
  return db.prepare(`PRAGMA table_info(${table})`).all().map((r) => String(r.name))
}

function hasColumns(db, table, wanted) {
  const names = columns(db, table)
  return wanted.every((c) => names.includes(c))
}

// ---------- 1. 临时副本：已有库的迁移，且重复执行安全 ----------
rmSync(workDir, { recursive: true, force: true })
mkdirSync(workDir, { recursive: true })
if (existsSync(realDb)) {
  copyFileSync(realDb, copyDb)
  const db = new DatabaseSync(copyDb)
  const first = migrate(db)
  check('副本首次迁移不抛错', true, `补了 ${first} 列`)
  const second = migrate(db)
  // 第二遍所有 ALTER 都撞 duplicate column，被容忍掉 → added 为 0 才算真幂等
  check('副本重复迁移不抛错且无新增列', second === 0, `第二次 added=${second}`)
  check('handwrite_session 已补齐 elapsed_ms / passed_at',
    hasColumns(db, 'handwrite_session', ['elapsed_ms', 'passed_at']))
  const row = db.prepare(`SELECT elapsed_ms, passed_at FROM handwrite_session LIMIT 1`).get()
  check('旧行读到默认值（elapsed_ms=0 / passed_at=null）',
    !row || (Number(row.elapsed_ms ?? 0) === 0 && (row.passed_at ?? null) === null),
    row ? `elapsed_ms=${row.elapsed_ms} passed_at=${row.passed_at}` : '表里还没有会话行')
  db.close()
} else {
  check('data/app.db 存在（副本迁移可以验）', false, realDb)
}

// ---------- 2. 真实库：应用启动时会跑同一组语句，这里提前跑掉并断言列 ----------
{
  const db = new DatabaseSync(realDb)
  db.exec('PRAGMA busy_timeout=8000')
  const added = migrate(db)
  check('真实 data/app.db 迁移不抛错', true, `本次补了 ${added} 列`)
  const cols = columns(db, 'handwrite_session')
  check('data/app.db · handwrite_session 有 elapsed_ms', cols.includes('elapsed_ms'))
  check('data/app.db · handwrite_session 有 passed_at', cols.includes('passed_at'))
  console.log(`      列清单：${cols.join(', ')}`)
  db.close()
}

console.log(failed ? `\n✗ ${failed} 项失败` : '\n✓ 全部通过')
process.exit(failed ? 1 : 0)