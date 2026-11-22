/**
 * R122b：调试深挖（单步/断点）+ md 渲染实测。
 *
 * A. 调试：点「单步跳过」×3、「继续」，看每步状态是否推进。
 * B. md：走界面发问（要求表格+标题+行内代码），等回复完截图看是否渲染。
 * 跑法：QA_PORT=9223 QA_QUIET=1 node scripts/qa/r122b-debug-md.mjs
 */
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)

/* ---------- A. 调试单步 ---------- */
await cdp.nav('/handwrite/fe-deep-clone')
await sleep(2400)
await cdp.evaluate(`document.querySelector('.pane-head .btn.sm')?.click(); return 1`)
await sleep(6000)
for (let i = 1; i <= 3; i++) {
  await cdp.evaluate(`[...document.querySelectorAll('.dbg-bar .btn')].find(b => b.innerText.includes('单步跳过'))?.click(); return 1`)
  await sleep(2500)
  const s = await cdp.evaluate(`
    return {
      status: document.querySelector('.dbg-status')?.innerText ?? null,
      vars: [...document.querySelectorAll('.var-row')].map(v => v.innerText.replace(/\\n/g, ' ')).slice(0, 4),
      err: document.querySelector('.dbg-err')?.innerText ?? null
    }
  `)
  console.log(`单步 ${i} 后 =`, JSON.stringify(s))
}
await cdp.shot('data/qa/r122b-steps.png')

/* ---------- B. md 渲染实测 ---------- */
await cdp.evaluate(`window.forge.handwrite.coachReset('fe-deep-clone'); return 1`)
await sleep(600)
await cdp.evaluate(`location.reload(); return 1`)
await sleep(2600)
await cdp.evaluate(`
  const ta = document.querySelector('.composer textarea')
  ta.value = '请用 markdown 回复：一个二级标题，加粗一句话，一个两行三列的表格，一句含行内代码的说明。'
  ta.dispatchEvent(new Event('input', { bubbles: true }))
  document.querySelector('.composer .btn')?.click()
  return 1
`)
const t0 = Date.now()
while (Date.now() - t0 < 240000) {
  const s = await cdp.evaluate(`return { typing: !!document.querySelector('.typing'), coach: document.querySelectorAll('.msg.coach').length }`)
  if (!s.typing && s.coach >= 1) break
  await sleep(1500)
}
await sleep(1500)
const md = await cdp.evaluate(`
  const last = [...document.querySelectorAll('.msg.coach')].at(-1)
  const body = last?.querySelector('.md-body')
  return {
    has: !!body,
    html: body ? body.innerHTML.slice(0, 400) : null,
    headings: body ? body.querySelectorAll('h1,h2,h3').length : 0,
    tables: body ? body.querySelectorAll('table').length : 0,
    strong: body ? body.querySelectorAll('strong').length : 0,
    inlineCode: body ? body.querySelectorAll('code').length : 0,
    rawText: body ? body.innerText.slice(0, 200) : null
  }
`)
console.log('md 渲染 =', JSON.stringify(md, null, 2))
await cdp.shot('data/qa/r122b-md.png')
await cdp.close()
