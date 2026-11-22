/**
 * R124d：UI 端到端——重载页面（拉新代码+场景）→ 点「调试」→ 等回放 → 拖到中段截图 → 校验。
 */
import { DatabaseSync } from 'node:sqlite'
import { Cdp, sleep } from './cdp.mjs'

const ID = 'ai-prompt-core'
const db = new DatabaseSync('data/app.db')
const CODE = `function renderPrompt(tpl, vars) {
  let out = tpl
  for (const k in vars) {
    out = out.split('{' + k + '}').join(String(vars[k]))
  }
  return out
}

function parseOutput(text, schema) {
  const i = text.indexOf('{')
  const j = text.lastIndexOf('}')
  if (i < 0 || j < 0) throw new Error('没有 JSON')
  return JSON.parse(text.slice(i, j + 1))
}

function guardInput(text, policy) {
  if (typeof text !== 'string' || !text.trim()) return false
  if (text.length > policy.maxLength) return false
  for (const w of policy.banned) {
    if (text.includes(w)) return false
  }
  return true
}
`
const DRIVER = `check('占位符替换', () => {
  const r = renderPrompt('你好 {name}，{name} 的分数是 {score}', { name: '小李', score: 88 })
  console.log('渲染结果 =', r)
  same(r, '你好 小李，小李 的分数是 88')
})

check('输出解析', () => {
  const o = parseOutput('前缀 {"ok":true,"n":3} 后缀', null)
  console.log('解析 =', o)
  same(o.n, 3)
})`
db.prepare('UPDATE handwrite_session SET code=?, driver=?, updated_at=? WHERE handwrite_id=?')
  .run(CODE, DRIVER, new Date().toISOString().slice(0, 19).replace('T', ' '), ID)
db.close()
console.log('DB 已预置')

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)
await cdp.nav('/handwrite/other') // 先挪走，再回来，保证组件重新挂载
await sleep(800)
await cdp.nav(`/handwrite/${ID}`)
await sleep(2000)

// 确认编辑器里是新代码
const codeOk = await cdp.evaluate(`return document.querySelector('.ed-scroll pre, .ed-scroll textarea')?.textContent?.includes('let out = tpl') || document.body.textContent.includes('let out = tpl')`)
console.log('编辑器是新代码:', codeOk)

// 点「调试」
await cdp.evaluate(`return (() => {
  const b = [...document.querySelectorAll('button')].find(x => x.textContent.trim() === '调试')
  if (!b) return 'no-button'
  b.click(); return 'clicked'
})()`)
console.log('点击调试')

// 等轨迹就绪
let ready = false
for (let i = 0; i < 40; i++) {
  await sleep(1000)
  ready = await cdp.evaluate(`return !!document.querySelector('.trace-grid')`)
  if (ready) break
}
console.log('轨迹就绪:', ready)
if (!ready) { await cdp.shot('data/qa/r124d-FAIL.png'); process.exit(1) }

// 停播 + 拖到中段
await cdp.evaluate(`return (() => {
  const p = [...document.querySelectorAll('button')].find(x => x.textContent.includes('暂停'))
  if (p) p.click()
  const rng = document.querySelector('.trace-seek input')
  if (rng) { rng.value = String(Math.floor(Number(rng.max) / 2)); rng.dispatchEvent(new Event('input', { bubbles: true })) }
  return 'ok'
})()`)
await sleep(600)
await cdp.shot('data/qa/r124d-1-mid.png')

const check = await cdp.evaluate(`return (() => {
  const seg = [...document.querySelectorAll('.tiny-seg button')].find(b => b.textContent.includes('调试'))
  const status = document.querySelector('.dbg-status')?.textContent.trim()
  const acts = document.querySelectorAll('.trace-code .drv-line.act').length
  const hits = document.querySelectorAll('.trace-code .drv-line.hit').length
  const vars = [...document.querySelectorAll('.var-row')].map(v => v.textContent.trim().slice(0, 40))
  const h4s = [...document.querySelectorAll('.trace-code h4')].map(h => h.textContent.trim())
  return JSON.stringify({ seg: seg?.textContent.trim(), status, actLines: acts, hitLines: hits, h4s, vars: vars.slice(0, 5) })
})()`)
console.log('校验:', check)
await cdp.close()
console.log('DONE')
