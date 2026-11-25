// r137-db-lock.mjs —— 别的实例正持有库时，启动还救不救得回来、会不会卡死。
//
// 线上事故：用户点开手写代码，工作台报
//   Error invoking remote method 'handwrite.coachOpen': Error: 数据库尚未初始化
// 启动日志的真因是 `database is locked`。原先把 PRAGMA 写成一句：
//   PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=4000
// busy_timeout **排在 WAL 后面**，而切换 journal_mode 要独占锁：别人开着库时它用默认的
// 0 等待立刻返回 SQLITE_BUSY → 整条 exec 抛错 → initDatabase 失败 → 应用在没有库的
// 状态下起了窗口，每个页面都报「数据库尚未初始化」。
//
// 修的过程中还踩到第二个坑：只把 busy_timeout 提前、WAL 失败就降级继续，会让后面
// 几十条 DDL **每条各等满 timeout**——实测主进程被同步卡 91 秒，界面完全无响应。
// 所以现在先用 BEGIN IMMEDIATE 探一次锁：拿不到就立刻抛，由重试循环等一会儿再来。
//
// 本脚本验证三件事：
//   1. 旧顺序在别人持锁时立刻失败（复现事故）
//   2. 新序列（探测 + 重试）能等到锁放开并成功，且总耗时不失控
//   3. WAL 切不过去也能读库（降级不致命）
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'

const dir = mkdtempSync(join(tmpdir(), 'forge-lock-'))
const dbPath = join(dir, 'app.db')

const results = []
const rec = (name, ok, detail) => {
  results.push({ ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  · ' + detail : ''}`)
}

// 另一个实例：把库留在默认（DELETE）日志模式，并拿住 EXCLUSIVE 写锁 3 秒。
// 这正是事故现场：库还没被谁切过 WAL，而另一处正在迁移 / seed 的写事务里。
const HOLD_MS = 3000
const holder = spawn(process.execPath, ['-e', `
  const { DatabaseSync } = require('node:sqlite')
  const db = new DatabaseSync(${JSON.stringify(dbPath)})
  db.exec('CREATE TABLE IF NOT EXISTS t(x INTEGER)')
  db.exec('BEGIN EXCLUSIVE')
  db.exec('INSERT INTO t(x) VALUES(1)')
  console.log('locked')
  setTimeout(() => { try { db.exec('COMMIT') } catch {} ; process.exit(0) }, ${HOLD_MS})
`], { stdio: ['ignore', 'pipe', 'pipe'] })
await new Promise(r => holder.stdout.once('data', r))
await new Promise(r => setTimeout(r, 300))   // 确认它已进入 BEGIN EXCLUSIVE

// [1] 旧顺序：busy_timeout 在 WAL 之后同一句里
{
  const t0 = Date.now()
  try {
    const db = new DatabaseSync(dbPath)
    db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=4000`)
    db.exec('SELECT 1')
    db.close()
    rec('旧顺序在别人持锁时失败（复现事故）', false, `意外成功 ${Date.now() - t0}ms`)
  } catch (e) {
    const ms = Date.now() - t0
    rec('旧顺序在别人持锁时失败（复现事故）', /locked|busy/i.test(String(e?.message)), `${ms}ms · ${String(e?.message ?? e)}`)
  }
}

// [2] 新序列：与 src/main/db.ts 的 initDatabase + bootDatabase 一致
const sleepSync = (ms) => { const a = new Int32Array(new SharedArrayBuffer(4)); Atomics.wait(a, 0, 0, ms) }
function tryInit() {
  const db = new DatabaseSync(dbPath)
  db.exec(`PRAGMA busy_timeout=2500`)
  // 先探一次写锁：拿不到立刻抛，绝不让后面每条 DDL 各等一遍
  try { db.exec('BEGIN IMMEDIATE'); db.exec('ROLLBACK') } catch (e) { try { db.close() } catch {}; throw e }
  try { db.exec(`PRAGMA journal_mode=WAL`) } catch { /* 降级继续 */ }
  db.exec(`PRAGMA foreign_keys=ON`)
  return db
}
{
  const t0 = Date.now()
  const errs = []
  let ok = false
  for (let i = 1; i <= 4; i++) {
    try { const db = tryInit(); db.close(); ok = true; break } catch (e) {
      errs.push(String(e?.message ?? e))
      if (!/locked|busy/i.test(errs.at(-1)) || i === 4) break
      sleepSync(800)
    }
  }
  const ms = Date.now() - t0
  // 判据不只是「最终成功」，还要「没有卡死」：4 次重试的总耗时必须远小于 91 秒那条老路
  rec('新序列（探测 + 重试）等到锁放开并成功', ok, `${ms}ms · ${errs.length} 次失败`)
  rec('等锁总耗时不失控（< 15s，不是 91s）', ms < 15000, `${ms}ms`)
}

// [3] WAL 切换失败也必须能继续用（降级路径）
{
  const db = new DatabaseSync(dbPath)
  db.exec(`PRAGMA busy_timeout=2500`)
  let walFailed = false
  try { db.exec(`PRAGMA journal_mode=WAL`) } catch { walFailed = true }
  db.exec(`PRAGMA foreign_keys=ON`)
  const ok = db.prepare('SELECT COUNT(*) n FROM t').get().n >= 0
  db.close()
  rec('WAL 切不过去也能读库（降级不致命）', ok, walFailed ? 'WAL 降级' : 'WAL 正常')
}

holder.kill()
await new Promise(r => setTimeout(r, 400))
try { rmSync(dir, { recursive: true, force: true }) } catch { /* Windows 上句柄释放慢，留给系统清 */ }
const failed = results.filter(r => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} PASS`)
if (failed.length) process.exit(1)