/**
 * R123b：对话区功能验证（清空后的轮次）。
 * reload 用 setTimeout 免等待写法，避免导航打断 evaluate。
 * 跑法：QA_PORT=9223 QA_QUIET=1 node scripts/qa/r123b-chat.mjs
 */
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)
await cdp.nav('/handwrite/fe-deep-clone')
await sleep(2600)

// 只清对话，保留代码；reload 让界面回到开场白
await cdp.evaluate(`return window.forge.handwrite.coachClearMsgs('fe-deep-clone')`)
await sleep(400)
await cdp.evaluate(`setTimeout(() => location.reload(), 50); return 1`)
await sleep(3200)

const ui0 = await cdp.evaluate(`
  return {
    msgs: document.querySelectorAll('.msg').length,
    rounds: document.querySelectorAll('.msg.user').length,
    stats: document.querySelector('.coach-stats')?.innerText ?? null,
    headBtns: [...document.querySelectorAll('.coach-head button')].map(b => b.innerText.trim())
  }
`)
console.log('清空后 UI =', JSON.stringify(ui0))

// 发一条要表格的：验 md 表格样式 + 统计栏 + 复制/删除按钮
await cdp.evaluate(`
  const ta = document.querySelector('.composer textarea')
  ta.value = '用 markdown 回复：一个表格对比浅拷贝和深拷贝（两行三列），一个二级标题。'
  ta.dispatchEvent(new Event('input', { bubbles: true }))
  document.querySelector('.composer .btn')?.click()
  return 1
`)
const t0 = Date.now()
while (Date.now() - t0 < 200000) {
  const s = await cdp.evaluate(`return { caret: !!document.querySelector('.caret'), typing: !!document.querySelector('.typing'), coach: document.querySelectorAll('.msg.coach').length }`)
  if (!s.caret && !s.typing && s.coach >= 2) break
  await sleep(2000)
}
await sleep(1500)
const ui1 = await cdp.evaluate(`
  const last = [...document.querySelectorAll('.msg.coach')].at(-1)
  const table = last?.querySelector('.md-body table')
  const th = table?.querySelector('th')
  return {
    rounds: document.querySelectorAll('.msg.user').length,
    stats: document.querySelector('.coach-stats')?.innerText ?? null,
    tableBorder: table ? getComputedStyle(th).borderTopWidth : null,
    thBg: table ? getComputedStyle(th).backgroundColor : null,
    headings: last?.querySelectorAll('.md-body h2').length ?? 0,
    acts: [...document.querySelectorAll('.msg-act')].map(b => b.innerText.trim()),
    selectable: getComputedStyle(last?.querySelector('.bubble')).userSelect
  }
`)
console.log('回复后 UI =', JSON.stringify(ui1, null, 2))
await cdp.shot('data/qa/r123b-chat.png')

// 删除用户那条 → 界面 + 库里同时少
const del = await cdp.evaluate(`
  const u = document.querySelector('.msg.user .msg-act.danger')
  u?.click()
  return !!u
`)
await sleep(900)
const afterDel = await cdp.evaluate(`
  return {
    userMsgs: document.querySelectorAll('.msg.user').length,
    dbMsgs: window.forge.handwrite.coachOpen('fe-deep-clone').msgs.length
  }
`)
console.log('删除用户消息 =', JSON.stringify({ clicked: del, ...afterDel }))
await cdp.close()
