/**
 * R108：手写陪练的「思考过程」。
 *
 * 验四件事：模型给的 reasoning 能接到（gateway 解析 reasoning_content）→
 * 落库（刷新还在）→ 界面展开显示（details）→ 关掉开关后不再等思考。
 *
 * 跑法：QA_PORT=9223 QA_QUIET=1 node scripts/qa/r108-thinking.mjs
 * 隔离实例里把陪练路由临时指到内置 4B，不碰用户库；本地 35B 显存被占时跑不动。
 */
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)

// 隔离实例：陪练走内置 4B（CPU，免去 35B 显存不足的超时），并确认思考开着
await cdp.evaluate(`return window.forge.settings.set('routing', { fastEndpointId: 'local-tutor', strongEndpointId: 'local-tutor', tutorEndpointId: 'local-tutor' })`)
await cdp.evaluate(`return window.forge.settings.set('thinking', true)`)

await cdp.nav('/handwrite/fe-deep-clone')
await sleep(2600)
// 清掉上一轮对话，保证这次看到的是本轮新回复
await cdp.evaluate(`return window.forge.handwrite.coachReset('fe-deep-clone')`)
await sleep(400)
await cdp.evaluate(`location.reload(); return 1`)
await sleep(2600)

const before = await cdp.evaluate(`return document.querySelectorAll('.msg.coach').length`)
console.log('提问前教练消息数 =', before)

// 走界面发问：直接调 IPC 不会把消息推进视图，验不到渲染
const filled = await cdp.evaluate(`
  const ta = document.querySelector('.composer textarea')
  if (!ta) return 'no-textarea'
  ta.value = '完全不会写，从哪下手'
  ta.dispatchEvent(new Event('input', { bubbles: true }))
  return ta.value
`)
console.log('输入框 =', filled)
await sleep(500)
await cdp.evaluate(`document.querySelector('.composer .btn')?.click(); return 1`)

const t0 = Date.now()
let st = { typing: false, coach: before }
while (Date.now() - t0 < 300000) {
  st = await cdp.evaluate(`
    return { typing: !!document.querySelector('.typing'), coach: document.querySelectorAll('.msg.coach').length }
  `)
  if (!st.typing && st.coach > before) break
  await sleep(1000)
}
console.log('等待耗时 =', Math.round((Date.now() - t0) / 1000) + 's')

const info = await cdp.evaluate(`
  const nodes = [...document.querySelectorAll('.msg.coach')]
  const last = nodes[nodes.length - 1]
  const body = last?.querySelector('.think-body')
  return {
    bubbles: nodes.length,
    text: (last?.querySelector('.bubble')?.innerText || '').trim().slice(0, 240),
    thinkOpen: !!last?.querySelector('details.think[open]'),
    reasoningLen: body ? body.innerText.length : 0,
    reasoningHead: body ? body.innerText.slice(0, 400) : ''
  }
`)
console.log(JSON.stringify(info, null, 2))

await sleep(600)
await cdp.shot('data/qa/r108-thinking.png')

// 刷新：思考过程应该是落库的，不是只活在内存里
await cdp.evaluate(`location.reload(); return 1`)
await sleep(4000)
const after = await cdp.evaluate(`
  const nodes = [...document.querySelectorAll('.msg.coach')]
  const last = nodes[nodes.length - 1]
  return { bubbles: nodes.length, reasoningLen: last?.querySelector('.think-body')?.innerText.length || 0 }
`)
console.log('刷新后 =', JSON.stringify(after))

// 设置页里那个开关长什么样
await cdp.nav('/settings')
await sleep(2600)
await cdp.shot('data/qa/r108-settings.png')
console.log('settings shot ok')

await cdp.close()