/**
 * 分步死锁扫描：第 k 步的代码，能不能仍然过第 1..k-1 步的测试？
 *
 * 为什么必须有这个检查：判题是**串行**的（runStages 一旦某步红了就停，后面的步全 skipped）。
 * 所以「第 k 步的代码把第 j 步的测试弄红了」不是小瑕疵，是死锁：
 * 用户写完第 k 步，卡在第 j 步的红上；而第 j 步的代码是他上一步已经通过过的，
 * 他无论怎么改第 k 步，那句红都不会消失。
 *
 * 实测事故（2026-11-20）：mini-vue-reactivity / lv2。第 1 步测试断言「有 activeEffect 时也不许记账」，
 * 第 2 步要求「必须记账」。官方的第 2 步参考解跑第 1 步测试就是红的 ——
 * 用户点「下一步」14 次，每次都被同一句「当前这一步还不会凭空建账本」挡住。
 *
 * 用法：node scripts/qa/diag-stage-backtrack.mjs [--only=<项目关键字>]
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runLevel } from '../../src/shared/project-core.mjs'

const srcDir = join(process.cwd(), 'content', 'projects')
const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7)
const files = readdirSync(srcDir).filter((f) => f.endsWith('.json')).sort()

let scanned = 0
let deadlocks = 0
const rows = []

for (const f of files) {
  if (only && !f.includes(only)) continue
  const p = JSON.parse(readFileSync(join(srcDir, f), 'utf8'))
  for (const lv of p.levels ?? []) {
    const stages = lv.stages ?? []
    if (stages.length < 2) continue
    scanned++
    const hits = []
    for (let k = 1; k < stages.length; k++) {
      for (let j = 0; j < k; j++) {
        const r = await runLevel(stages[k].code, stages[j].test, { timeoutMs: 4000 })
        if (!r.ok) {
          hits.push({
            code: stages[k].n, on: stages[j].n,
            failed: r.cases.filter((c) => !c.ok).map((c) => c.name),
            error: r.error?.message
          })
        }
      }
    }
    // finalCode 也要过所有步（最后一步写完就是交付状态）
    for (const st of stages) {
      const r = await runLevel(lv.finalCode, st.test, { timeoutMs: 4000 })
      if (!r.ok) {
        hits.push({ code: 'final', on: st.n, failed: r.cases.filter((c) => !c.ok).map((c) => c.name), error: r.error?.message })
      }
    }
    if (hits.length) {
      deadlocks++
      rows.push({ project: p.id, level: lv.id, title: lv.title, hits })
    }
  }
}

for (const r of rows) {
  console.log(`\n✗ ${r.project} / ${r.level}「${r.title}」`)
  for (const h of r.hits) {
    console.log(`   第 ${h.code} 步的代码 → 卡在第 ${h.on} 步：${h.failed.join('、') || h.error}`)
  }
}
console.log(`\n扫了 ${scanned} 关（≥2 步），有分步死锁的 ${deadlocks} 关`)
if (deadlocks) process.exitCode = 1