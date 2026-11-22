/**
 * R122c：调试深挖 v2 + md 渲染实测 v2。
 *
 * A. 调试：编辑器写入有真实语句的代码，点调试，逐行单步，看行号/变量是否推进。
 * B. md：coachReset 后等「新消息 > 旧消息数」再读渲染结果。
 * 跑法：QA_PORT=9223 QA_QUIET=1 node scripts/qa/r122c-debug-md.mjs
 */
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)

/* ---------- A. 调试：真实代码逐行单步 ---------- */
await cdp.nav('/handwrite/fe-deep-clone')
await sleep(2400)
const realCode = `function deepClone(value) {
  const copy = { ...value }
  copy.tag = 'cloned'
  return copy
}
`
await cdp.evaluate(`
  const ta = document.querySelector('.ed-scroll textarea')
  ta.value = ${JSON.stringify(realCode)}
  ta.dispatchEvent(new Event('input', { bubbles: true }))
  return ta.value
`)
await sleep(400)
await cdp.evaluate(`document.querySelector('.pane-head .btn.sm')?.click(); return 1`)
await sleep(6000)
for (let i = 1; i <= 4; i++) {
  const s = await cdp.evaluate(`
    return {
      status: document.querySelector('.dbg-status')?.innerText ?? null,
      vars: [...document.querySelectorAll('.var-row')].map(v => v.innerText.replace(/\\n/g, ' ')).slice(0, 4),
      frames: [...document.querySelectorAll('.frame-row')].map(f => f.innerText.replace(/\\n/g, ' ')).slice(0, 3),
      note: document.querySelector('.dbg-note')?.innerText ?? null,
      err: document.querySelector('.dbg-err')?.innerText ?? null
    }
  `)
  console.log(`步前 ${i} =`, JSON.stringify(s))
  await cdp.evaluate(`[...document.querySelectorAll('.dbg-bar .btn')].find(b => b.innerText.includes('单步跳过'))?.click(); return 1`)
  await sleep(2200)
}
await cdp.shot('data/qa/r122c-steps.png')
await cdp.evaluate(`[...document.querySelectorAll('.dbg-bar .btn')].find(b => b.innerText.includes('停止'))?.click(); return 1`)
await sleep(800)

/* ---------- B. md 渲染实测 v2 ---------- */
const before = await cdp.evaluate(`return document.querySelectorAll('.msg').length`)
await cdp.evaluate(`window.forge.handwrite.coachReset('fe-deep-clone'); return 1`)
await sleep(900)
await cdp.evaluate(`location.reload(); return 1`)
await sleep(2800)
const afterReset = await cdp.evaluate(`return document.querySelectorAll('.msg').length`)
console.log('消息数 reset 前/后 =', before, '/', afterReset)

await cdp.evaluate(`
  const ta = document.querySelector('.composer textarea')
  ta.value = '请用 markdown 回复：一个二级标题，加粗一句话，一个两行三列的表格，一句含行内代码的说明。'
  ta.dispatchEvent(new Event('input', { bubbles: true }))
  document.querySelector('.composer .btn')?.click()
  return 1
`)
const t0 = Date.now()
const base = await cdp.evaluate(`return document.querySelectorAll('.msg.coach').length`)
while (Date.now() - t0 < 240000) {
  const s = await cdp.evaluate(`return { typing: !!document.querySelector('.typing'), coach: document.querySelectorAll('.msg.coach').length }`)
  if (!s.typing && s.coach > base) break
  await sleep(1500)
}
await sleep(1500)
const md = await cdp.evaluate(`
  const last = [...document.querySelectorAll('.msg.coach')].at(-1)
  const body = last?.querySelector('.md-body')
  return {
    headings: body ? body.querySelectorAll('h1,h2,h3').length : 0,
    tables: body ? body.querySelectorAll('table').length : 0,
    strong: body ? body.querySelectorAll('strong').length : 0,
    inlineCode: body ? body.querySelectorAll('code').length : 0,
    htmlHead: body ? body.innerHTML.slice(0, 300) : null,
    raw: body ? body.innerText.slice(0, 160) : null
  }
`)
console.log('md 渲染 =', JSON.stringify(md, null, 2))
await cdp.shot('data/qa/r122c-md.png')
await cdp.close()
