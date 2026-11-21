// 诊断：进关 → 改一行注释 → 通电，盯住每一步的代码全文到底有没有少行。
import { join } from 'node:path'
import { Cdp, sleep } from './cdp.mjs'

const root = join(import.meta.dirname, '..', '..')
const cdp = await Cdp.connect(20)
const dump = async (tag) => {
  const r = await cdp.evaluate(`
    const ta = document.querySelector('.ce-ta');
    return { v: ta?.value ?? '', lines: (ta?.value ?? '').split('\\n').length }
  `)
  console.log(`--- ${tag} (${r.lines} 行)\n${JSON.stringify(r.v)}`)
  return r
}

await cdp.metrics(1444, 881)
await cdp.nav('/handwrite')
await sleep(1500)
await cdp.evaluate("document.querySelector('.hcard')?.click(); await new Promise(r => setTimeout(r, 1000)); return 1")
await cdp.evaluate("document.querySelectorAll('.lv')[0]?.click(); await new Promise(r => setTimeout(r, 600)); return 1")
await cdp.evaluate("document.querySelector('.enter')?.click(); await new Promise(r => setTimeout(r, 1600)); return 1")
console.log('位置：', await cdp.evaluate('return location.hash'))

const before = await dump('进关')

// 只改注释里的一个字：行数必须不变
const afterReplace = await cdp.evaluate(`
  const ta = document.querySelector('.ce-ta');
  const v = ta.value.replace('第 1 步', '第 1 步 · 试一下');
  ta.value = v;
  ta.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: '·' }));
  return { v, lines: v.split('\\n').length }
`)
console.log(`--- 赋值后（脚本算出来的）${afterReplace.lines} 行\n${JSON.stringify(afterReplace.v)}`)

await sleep(500)
const settled = await dump('Vue 收下之后')
console.log('行数变化：', before.lines, '→', settled.lines, '；内容一致：', afterReplace.v === settled.v)

await cdp.evaluate("document.querySelector('.ignite').click(); await new Promise(r => setTimeout(r, 2600)); return 1")
const res = await cdp.evaluate(`
  return {
    head: document.querySelector('.bubble-head')?.textContent?.trim(),
    name: document.querySelector('.bubble-name')?.textContent?.trim(),
    taLines: document.querySelector('.ce-ta')?.value.split('\\n').length,
    taValue: document.querySelector('.ce-ta')?.value
  }
`)
console.log('通电后：', res.head, '/', res.name, '| 编辑器', res.taLines, '行')
console.log('编辑器全文：', JSON.stringify(res.taValue))

// 再试一次：把注释多打一个空格（不动行结构），看是否同样丢行
await cdp.evaluate(`
  const ta = document.querySelector('.ce-ta');
  ta.value = ta.value.replace('试一下', '试两下');
  ta.dispatchEvent(new InputEvent('input', { bubbles: true }));
  return 1
`)
await sleep(400)
const twice = await dump('第二次改动后')
console.log('再通电')
await cdp.evaluate("document.querySelector('.ignite').click(); await new Promise(r => setTimeout(r, 2400)); return 1")
const res2 = await cdp.evaluate(`
  return { head: document.querySelector('.bubble-head')?.textContent?.trim(), taValue: document.querySelector('.ce-ta')?.value }
`)
console.log('第二次通电：', res2.head, '| 行数', res2.taValue.split('\n').length)
console.log(JSON.stringify(res2.taValue))

await cdp.clearMetrics()
await cdp.close()
try {
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(join(root, 'data', 'app.db'))
  db.prepare("DELETE FROM project_progress WHERE project_id IN ('mini-vue-reactivity','fe-reactivity-from-scratch')").run()
  db.close()
} catch { /* ignore */ }
console.log('完成')