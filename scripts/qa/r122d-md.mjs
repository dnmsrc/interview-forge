/**
 * R122d：md 渲染实测 v3 —— 逐步观察 ask 是否真的发出去。
 * 跑法：QA_PORT=9223 QA_QUIET=1 node scripts/qa/r122d-md.mjs
 */
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)
await cdp.nav('/handwrite/fe-deep-clone')
await sleep(2600)

const pre = await cdp.evaluate(`
  const ta = document.querySelector('.composer textarea')
  ta.value = '请用 markdown 回复：一个二级标题，加粗一句话，一个两行三列的表格，一句含行内代码的说明。'
  ta.dispatchEvent(new Event('input', { bubbles: true }))
  return {
    draft: ta.value.slice(0, 40),
    btnDisabled: document.querySelector('.composer .btn')?.disabled ?? null,
    coach: document.querySelectorAll('.msg.coach').length
  }
`)
console.log('发送前 =', JSON.stringify(pre))
await sleep(600)

await cdp.evaluate(`document.querySelector('.composer .btn')?.click(); return 1`)
for (let i = 0; i < 10; i++) {
  const s = await cdp.evaluate(`
    return {
      typing: !!document.querySelector('.typing'),
      coach: document.querySelectorAll('.msg.coach').length,
      msgs: document.querySelectorAll('.msg').length,
      streamLen: [...document.querySelectorAll('.msg.coach .bubble')].map(b => b.innerText.length).join(','),
      toast: document.querySelector('[class*="toast"]')?.innerText ?? null
    }
  `)
  console.log(`t+${i}s =`, JSON.stringify(s))
  if (s.msgs > pre.coach + 1 || (i > 2 && !s.typing && s.msgs > 2)) break
  await sleep(1000)
}
// 等流式结束（占位消息被正式消息替换：思考 details 关闭 & caret 消失）
const t0 = Date.now()
while (Date.now() - t0 < 200000) {
  const s = await cdp.evaluate(`
    return {
      caret: !!document.querySelector('.caret'),
      typing: !!document.querySelector('.typing'),
      coach: document.querySelectorAll('.msg.coach').length,
      textLen: [...document.querySelectorAll('.msg.coach .bubble')].map(b => b.innerText.length).join(',')
    }
  `)
  if (!s.caret && !s.typing && s.coach >= 2) break
  await sleep(2000)
}
console.log('流式结束，等 2s 读渲染')
await sleep(2000)
const md = await cdp.evaluate(`
  const last = [...document.querySelectorAll('.msg.coach')].at(-1)
  const body = last?.querySelector('.md-body')
  return {
    headings: body ? body.querySelectorAll('h1,h2,h3').length : 0,
    tables: body ? body.querySelectorAll('table').length : 0,
    strong: body ? body.querySelectorAll('strong').length : 0,
    inlineCode: body ? body.querySelectorAll('code').length : 0,
    html: body ? body.innerHTML.slice(0, 500) : null,
    raw: body ? body.innerText.slice(0, 200) : null
  }
`)
console.log('md 渲染 =', JSON.stringify(md, null, 2))
await cdp.shot('data/qa/r122d-md.png')
await cdp.close()
