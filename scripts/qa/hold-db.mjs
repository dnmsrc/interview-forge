// hold-db.mjs <秒> —— 模拟「另一个实例正拿着库不放」。
// 用 EXCLUSIVE 事务占住 data/app.db：新实例的 initDatabase 会撞 database is locked。
import { DatabaseSync } from 'node:sqlite'

const secs = Number(process.argv[2] || 60)
const db = new DatabaseSync(process.env.FORGE_DATA_DIR_ABS || 'data/app.db')
db.exec(`PRAGMA busy_timeout=2000`)
db.exec(`BEGIN EXCLUSIVE`)
db.exec(`INSERT INTO meta(key,value) VALUES('__hold__','1') ON CONFLICT(key) DO UPDATE SET value=excluded.value`)
console.log('locked-until', new Date(Date.now() + secs * 1000).toISOString())
setTimeout(() => { try { db.exec('ROLLBACK') } catch {} ; process.exit(0) }, secs * 1000)
// 外部 kill 也要尽量把事务撤掉，别把库留给下一个进程去解锁
process.on('SIGTERM', () => { try { db.exec('ROLLBACK') } catch {}; process.exit(0) })