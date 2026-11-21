// r82：底栏删掉后的台面 + 标题行 ⓘ 悬停卡片 + 过关后顶栏变「下一步」
import { Cdp, sleep } from '../../scripts/qa/cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1200, 825)
await cdp.evaluate(`try { localStorage.setItem('forge.hw.prelude.mini-deep-clone.lv1','1') } catch {}; return 1`)
await cdp.nav('/handwrite/fe-deep-clone-equivalent/lv1').catch(() => {})
await cdp.nav('/handwrite/fe-deep-clone/lv1')
await sleep(2600)

const clean = await cdp.evaluate(`return {
  foot: !!document.querySelector('.foot'),
  info: !!document.querySelector('.goal-info'),
  card: !!document.querySelector('.note-card'),
  ignite: document.querySelector('.ignite')?.innerText.trim() ?? null,
  benchH: document.querySelector('.canvas')?.getBoundingClientRect().height,
  winH: window.innerHeight
}`)
await cdp.shot('data/qa/r82-a-bench.png')

// 悬停 ⓘ → 卡片
await cdp.evaluate(`document.querySelector('.goal-info')?.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true })); return 1`)
await sleep(500)
const card = await cdp.evaluate(`return {
  open: !!document.querySelector('.note-card'),
  heads: [...document.querySelectorAll('.note-h')].map(n => n.innerText.trim()),
  h: Math.round(document.querySelector('.note-card')?.getBoundingClientRect().height ?? 0),
  overflowY: (() => { const c = document.querySelector('.note-card'); return c ? c.scrollHeight > c.clientHeight + 1 : null })()
}`)
await cdp.shot('data/qa/r82-b-note.png')

// 鼠标移到卡片上：不该关（真实顺序：先离开图标，再进卡片）
await cdp.evaluate(`document.querySelector('.goal-info')?.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true })); return 1`)
await sleep(80)
await cdp.evaluate(`document.querySelector('.note-card')?.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true })); return 1`)
await sleep(450)
const stay = await cdp.evaluate(`return !!document.querySelector('.note-card')`)

// 写入第 1 步的正确实现并通电
await cdp.evaluate(`(() => {
  const ta = document.querySelector('.ce-ta')
  ta.value = "function deepClone(value) {\\n  if (value === null || typeof value !== 'object') return value\\n\\n  const out = Array.isArray(value) ? [] : {}\\n  for (const key in value) {\\n    out[key] = deepClone(value[key])\\n  }\\n  return out\\n}"
  ta.dispatchEvent(new Event('input', { bubbles: true }))
  return 1
})()`)
await sleep(400)
await cdp.evaluate(`document.querySelector('.goal-info')?.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true })); return 1`)
await cdp.evaluate(`document.querySelector('.ignite')?.click(); return 1`)
await sleep(2200)
const passed = await cdp.evaluate(`return {
  ignite: document.querySelector('.ignite')?.innerText.trim() ?? null,
  ok: !!document.querySelector('.goal-ok'),
  foot: !!document.querySelector('.foot')
}`)
await cdp.shot('data/qa/r82-c-passed.png')

console.log('① 干净台面：', JSON.stringify(clean))
console.log('② 悬停卡片：', JSON.stringify(card))
console.log('③ 移进卡片保持：', stay)
console.log('④ 通电通过后：', JSON.stringify(passed))
await cdp.metrics(1444, 881)
await cdp.close()