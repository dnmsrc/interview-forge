// 手写题的通电台（/handwrite/:id/:lv）：九段轨道、检查点、通电、断点诊断。
// 用法：node scripts/qa/r58-bench.mjs
import { Cdp, sleep } from './cdp.mjs'
const cdp = await Cdp.connect()
cdp.clearErrors()
await cdp.metrics(1444, 881)
await sleep(500)

await cdp.nav('/handwrite/fe-reactivity-from-scratch/lv2')
await sleep(2600)
await cdp.waitFor(`!!document.querySelector('.rail')`, 20000, '轨道')
console.log('lv2 轨道:', await cdp.evaluate(`
  return JSON.stringify({
    segs: [...document.querySelectorAll('.seg')].map(s => s.className.replace('seg ', '') + ':' + s.textContent.trim()),
    counter: document.querySelector('.counter')?.textContent?.replace(/\\s+/g, ' ').trim()
  })
`))
console.log('lv2 检查点:', await cdp.evaluate(`
  return JSON.stringify({
    title: document.querySelector('.stage-head h2')?.textContent?.trim(),
    tag: document.querySelector('.stage-tag')?.textContent?.replace(/\\s+/g, ' ').trim(),
    ports: [...document.querySelectorAll('.port-row')].map(p => ({
      ok: p.classList.contains('ok'),
      name: p.querySelector('.port-name')?.textContent?.replace(/\\s+/g, ' ').trim(),
      diag: p.querySelector('.port-diag')?.textContent?.trim() ?? null
    })),
    note: document.querySelector('.block-note')?.textContent?.trim(),
    foot: document.querySelector('.write-foot')?.textContent?.replace(/\\s+/g, ' ').trim()
  })
`))
await cdp.shot('data/qa/r58-bench.png')

const over = async (w, h, tag) => {
  await cdp.metrics(w, h)
  await sleep(500)
  const o = await cdp.evaluate(`return JSON.stringify({ ow: document.documentElement.scrollWidth - innerWidth, oh: document.documentElement.scrollHeight - innerHeight })`)
  console.log(tag, o)
  return o
}
await over(1444, 620, '620 高:')
await over(1120, 800, '1120 宽:')
await cdp.metrics(1444, 881)
await sleep(400)

// 已通关的 lv1：整段全绿的样子
await cdp.nav('/handwrite/fe-reactivity-from-scratch/lv1')
await sleep(2600)
console.log('lv1:', await cdp.evaluate(`
  return JSON.stringify({
    segs: [...document.querySelectorAll('.seg')].map(s => s.className.replace('seg ', '')).join(','),
    okPorts: document.querySelectorAll('.port-row.ok').length,
    tag: document.querySelector('.stage-tag')?.textContent?.replace(/\\s+/g, ' ').trim(),
    foot: document.querySelector('.write-foot')?.textContent?.replace(/\\s+/g, ' ').trim()
  })
`))
await cdp.shot('data/qa/r58-done.png')

console.log('errors:', JSON.stringify(cdp.errors()).slice(0, 500))
await cdp.close()