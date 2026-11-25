// r141-db-recover.mjs —— 库被占用时的完整闭环：横幅 → 点重试 → 恢复
//
// 编排（脚本本身只负责界面那半段，因为「谁锁库、什么时候放」得由外部控制）：
//   1. 准备一个独立小库：
//        mkdir -p data/qa/r141-db
//        node -e "const {DatabaseSync}=require('node:sqlite');new DatabaseSync('data/qa/r141-db/app.db').exec('CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT)')"
//   2. 占住它（30 秒）：
//        FORGE_DATA_DIR_ABS=data/qa/r141-db/app.db node scripts/qa/hold-db.mjs 30 &
//   3. 在锁还在的时候起实例（换 instance 号避免撞单实例锁）：
//        FORGE_DATA_DIR="<abs>/data/qa/r141-db" npm run dev:bg -- --instance=8 --hidden
//   4. 等它把 4 次重试跑完（约 15s），再等锁释放，然后跑本脚本：
//        QA_QUIET=1 QA_PORT=9229 node scripts/qa/r141-db-recover.mjs
//
// 断言：
//   a) 失败时顶栏挂着横幅，文案是「能照着做」的中文，且页面里不再出现「数据库尚未初始化」
//   b) 点「重试」后横幅消失、health.ok 变 true（库通了就整页 reload）
import { Cdp, sleep } from './cdp.mjs'

const OUT = 'data/qa'
const main = await Cdp.connect()
const results = []
const rec = (name, ok, detail) => {
  results.push({ ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  · ' + detail : ''}`)
}

await main.metrics(1456, 877)

// [a] 失败态：横幅在、文案可操作、没有内部术语
const before = await main.evaluate(`
  const f = document.querySelector('.db-flag')
  return {
    banner: !!f,
    txt: f?.querySelector('.db-flag-txt')?.textContent?.trim() || '',
    btn: f?.querySelector('.db-flag-btn')?.textContent?.trim() || '',
    internal: /数据库尚未初始化/.test(document.body.innerText),
  }
`)
rec('失败时挂横幅', before.banner)
rec('横幅文案能照着做（提到占用 / 关闭 / 重试）',
  /占用/.test(before.txt) && /(关闭|关掉)/.test(before.txt) && /重试/.test(before.txt), before.txt)
rec('横幅有「重试」按钮', before.btn === '重试', before.btn)
rec('页面不再出现「数据库尚未初始化」', !before.internal)
await main.shot(`${OUT}/r141-1-locked-banner.png`)

// [b] 点重试：库已放开，应恢复并整页 reload
const health0 = await main.evaluate(`try { return await window.forge.boot.retryDb() } catch (e) { return { ok: false, reason: String(e?.message || e) } }`)
rec('retryDb 在锁放开后成功', health0.ok === true, JSON.stringify(health0))

await sleep(2500)
const after = await main.evaluate(`
  let h = null; try { h = await window.forge.boot.health() } catch {}
  return { banner: !!document.querySelector('.db-flag'), health: h }
`)
rec('恢复后横幅消失', !after.banner)
rec('恢复后 health.ok=true', after.health?.ok === true, JSON.stringify(after.health?.dataDir))
await main.shot(`${OUT}/r141-2-recovered.png`)

await main.close()
const failed = results.filter(r => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} PASS`)
if (failed.length) process.exit(1)