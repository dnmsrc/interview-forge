// 复刻 r74 的序列（跑红 → 语法错误 → 点 ×），看气泡到底为什么关不上
import { join } from 'node:path'
import { Cdp, sleep } from './cdp.mjs'

const root = join(import.meta.dirname, '..', '..')
const cdp = await Cdp.connect(20)
await cdp.metrics(1444, 881)
await cdp.nav('/handwrite')
await sleep(1400)
await cdp.evaluate("document.querySelector('.hcard')?.click(); await new Promise(r=>setTimeout(r,900)); return 1")
await cdp.evaluate("document.querySelectorAll('.lv')[0]?.click(); await new Promise(r=>setTimeout(r,500)); return 1")
await cdp.evaluate("document.querySelector('.enter')?.click(); await new Promise(r=>setTimeout(r,1500)); return 1")

const setCode = (js) => cdp.evaluate(`
  const nl = String.fromCharCode(10);
  const ta = document.querySelector('.ce-ta');
  const lines = ta.value.split(nl);
  ${js}
  ta.value = lines.join(nl);
  ta.dispatchEvent(new InputEvent('input', { bubbles: true }));
  return lines.length
`)

// 第一步：插入 return target 跑红
await setCode("const i = lines.findIndex((l) => /function\\s+reactive/.test(l)); lines.splice(i + 1, 0, '  return target');")
await sleep(300)
await cdp.evaluate("document.querySelector('.ignite').click(); await new Promise(r=>setTimeout(r,2600)); return 1")
console.log('跑红后：', await cdp.evaluate("return JSON.stringify({ bubble: !!document.querySelector('.bubble'), x: document.querySelectorAll('.bubble-x').length })"))

// 第二步：改成语法错误再通电
await cdp.evaluate(`
  const ta = document.querySelector('.ce-ta');
  ta.value = ta.value.replace('return target', 'return target(');
  ta.dispatchEvent(new InputEvent('input', { bubbles: true }));
  return 1
`)
await sleep(300)
await cdp.evaluate("document.querySelector('.ignite').click(); await new Promise(r=>setTimeout(r,2400)); return 1")
console.log('语法错误后：', await cdp.evaluate("return JSON.stringify({ bubble: !!document.querySelector('.bubble'), x: document.querySelectorAll('.bubble-x').length, head: document.querySelector('.bubble-head')?.textContent?.trim() })"))

// 点 ×，并连查几次
await cdp.evaluate("document.querySelector('.bubble-x').click(); return 1")
for (const ms of [0, 80, 200, 500, 1000]) {
  if (ms) await sleep(ms === 0 ? 0 : 80)
  const r = await cdp.evaluate("return JSON.stringify({ bubble: !!document.querySelector('.bubble'), x: document.querySelectorAll('.bubble-x').length })")
  console.log(`点后 +${ms}ms：`, r)
}

await cdp.clearMetrics()
await cdp.close()
try {
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(join(root, 'data', 'app.db'))
  db.prepare("DELETE FROM project_progress WHERE project_id IN ('mini-vue-reactivity','fe-reactivity-from-scratch')").run()
  db.close()
} catch { /* ignore */ }