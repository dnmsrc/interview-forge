/**
 * R123d：最终验证 —— 表格样式、删除落库、清空对话（开场白保留）。
 * 跑法：QA_PORT=9223 QA_QUIET=1 node scripts/qa/r123d-final.mjs
 */
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)
await cdp.nav('/handwrite/fe-deep-clone')
await sleep(3000)

const ask = async (q) => {
  await cdp.evaluate(`
    const ta = document.querySelector('.composer textarea')
    ta.value = ${JSON.stringify(q)}
    ta.dispatchEvent(new Event('input', { bubbles: true }))
    setTimeout(() => document.querySelector('.composer .btn')?.click(), 80)
    return 1
  `)
  const t0 = Date.now()
  while (Date.now() - t0 < 180000) {
    const s = await cdp.evaluate(`return { c: !!document.querySelector('.caret'), t: !!document.querySelector('.typing') }`)
    if (!s.c && !s.t) { await sleep(800); if (!(await cdp.evaluate(`return !!document.querySelector('.caret')`))) break }
    await sleep(2000)
  }
  await sleep(1200)
}

await ask('给我一个 markdown 表格：第一列表头写法，第二列拷到哪一层，两行数据（= 浅拷贝；structuredClone 深拷贝）。只回表格和一句话。')

const ui = await cdp.evaluate(`
  const last = [...document.querySelectorAll('.msg.coach')].at(-1)
  const table = last?.querySelector('.md-body table')
  const th = table?.querySelector('th')
  return {
    hasTable: !!table,
    thBorder: th ? getComputedStyle(th).borderTopWidth + ' ' + getComputedStyle(th).borderTopStyle : null,
    thBg: th ? getComputedStyle(th).backgroundColor : null,
    zebra: table ? getComputedStyle(table.querySelectorAll('tbody tr')[1]).backgroundColor : null,
    stats: document.querySelector('.coach-stats')?.innerText ?? null
  }
`)
console.log('表格样式 =', JSON.stringify(ui))
await cdp.shot('data/qa/r123d-table.png')

// 删除一条用户消息：界面 + 库里同时少
const dbBefore = await cdp.evaluate(`return window.forge.handwrite.coachOpen('fe-deep-clone').msgs.length`)
await cdp.evaluate(`document.querySelector('.msg.user .msg-act.danger')?.click(); return 1`)
await sleep(900)
const uiAfter = await cdp.evaluate(`return { userMsgs: document.querySelectorAll('.msg.user').length, all: document.querySelectorAll('.msg').length }`)
const dbAfter = await cdp.evaluate(`return window.forge.handwrite.coachOpen('fe-deep-clone').msgs.length`)
console.log('删除 =', JSON.stringify({ dbBefore, uiAfter, dbAfter }))

// 只清对话：开场白保留、代码不动
const codeBefore = await cdp.evaluate(`return document.querySelector('.ed-scroll textarea')?.value?.slice(0, 30)`)
await cdp.evaluate(`
  const btns = [...document.querySelectorAll('.coach-head button')]
  btns.find(b => b.innerText.includes('清空对话'))?.click()
  return 1
`)
await sleep(800)
await cdp.evaluate(`
  const btns = [...document.querySelectorAll('.coach-head button')]
  btns.find(b => b.innerText.includes('再点一次'))?.click()
  return 1
`)
await sleep(2500)
const afterClear = await cdp.evaluate(`
  return {
    msgs: document.querySelectorAll('.msg').length,
    openingHead: document.querySelector('.msg.coach .bubble')?.innerText?.slice(0, 40) ?? null,
    code: document.querySelector('.ed-scroll textarea')?.value?.slice(0, 30)
  }
`)
console.log('清空对话 =', JSON.stringify({ codeBefore, ...afterClear }))
await cdp.close()
