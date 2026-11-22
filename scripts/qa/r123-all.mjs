/**
 * R123：七项功能整体验证。
 *
 * 1 archify 渲染（合法 JSON 直接过 + 坏 JSON 回落）
 * 2 统计栏（问一轮后轮数/上下文/token/速度显示）
 * 3 删除单条 → 库里和界面同时少
 * 4 只清对话 → 代码保留
 * 5 md 表格样式（渲染出带边框表格）
 * 6 复制/删除按钮存在
 * 跑法：QA_PORT=9223 QA_QUIET=1 node scripts/qa/r123-all.mjs
 */
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)
await cdp.nav('/handwrite/fe-deep-clone')
await sleep(2600)

/* ---------- 1. archify 渲染（直接调 IPC，不走模型） ---------- */
const goodJson = JSON.stringify({
  schema_version: 1, diagram_type: 'workflow',
  meta: { title: '深拷贝流程' },
  lanes: [{ id: 'lane1', label: '主流程' }],
  nodes: [
    { id: 'n1', lane: 'lane1', col: 0, type: 'backend', label: '拷贝第一层' },
    { id: 'n2', lane: 'lane1', col: 1, type: 'backend', label: '检查内层' },
    { id: 'n3', lane: 'lane1', col: 2, type: 'backend', label: '递归拷贝' }
  ],
  edges: [
    { from: 'n1', to: 'n2', label: '然后' },
    { from: 'n2', to: 'n3', label: '是对象' }
  ]
})
const badJson = '{"schema_version":1,"diagram_type":"workflow","meta":{"title":"x"},"lanes":[{"id":"a","label":"A"}],"nodes":[{"id":"n1","lane":"a","col":0,"type":"decision","label":"坏类型"}],"edges":[]}'
const r1 = await cdp.evaluate(`return window.forge.handwrite.archifyRender('fe-deep-clone', 'workflow', ${JSON.stringify(goodJson)})`)
console.log('archify 合法 JSON =', JSON.stringify({ ok: r1.ok, htmlLen: r1.html?.length ?? 0, note: r1.note }))
const r2 = await cdp.evaluate(`return window.forge.handwrite.archifyRender('fe-deep-clone', 'workflow', ${JSON.stringify(badJson)})`)
console.log('archify 坏 JSON（会走一次模型修复，可能慢） =', JSON.stringify({ ok: r2.ok, note: (r2.note ?? '').slice(0, 120) }))

/* ---------- 2-6. 对话区功能 ---------- */
// 清一次对话，从干净状态开始
await cdp.evaluate(`return window.forge.handwrite.coachClearMsgs('fe-deep-clone')`)
await sleep(500)
await cdp.evaluate(`location.reload(); return 1`)
await sleep(2600)

const ui0 = await cdp.evaluate(`
  return {
    msgs: document.querySelectorAll('.msg').length,
    rounds: document.querySelectorAll('.msg.user').length,
    stats: document.querySelector('.coach-stats')?.innerText ?? null,
    compressBtn: [...document.querySelectorAll('.coach-head button')].map(b => b.innerText.trim()),
    firstMsgActs: !!document.querySelector('.msg .msg-acts')
  }
`)
console.log('清空后 UI =', JSON.stringify(ui0))

// 发一条要表格的（顺便验 md 表格样式 + 统计栏）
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
    tableStyled: table ? getComputedStyle(th).borderTopWidth : null,
    thBg: table ? getComputedStyle(th).backgroundColor : null,
    acts: [...document.querySelectorAll('.msg-act')].map(b => b.innerText.trim())
  }
`)
console.log('回复后 UI =', JSON.stringify(ui1, null, 2))
await cdp.shot('data/qa/r123-chat.png')

// 删除用户那条消息 → 界面少一条 + 库里也少（用 coachOpen 验证）
const delUser = await cdp.evaluate(`
  const u = document.querySelector('.msg.user .msg-act.danger')
  u?.click()
  return !!u
`)
await sleep(800)
const afterDel = await cdp.evaluate(`
  return {
    userMsgs: document.querySelectorAll('.msg.user').length,
    reopen: window.forge.handwrite.coachOpen('fe-deep-clone').msgs.length
  }
`)
console.log('删除用户消息 =', JSON.stringify({ clicked: delUser, ...afterDel }))

await cdp.close()
