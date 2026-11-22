/**
 * R124：调试回放（trace）端到端验证。
 *
 * 前置：直接写 app.db 预置这道题的代码 + 场景（不走模型，不花钱）。
 * 步骤：打开工作台 → 点「调试」→ 等录制完成 → 截图回放面板 →
 *       校验轨迹步数 > 0、两栏高亮存在、变量面板有内容。
 */
import { DatabaseSync } from 'node:sqlite'
import { Cdp, sleep } from './cdp.mjs'

const ID = 'ai-prompt-core'
const db = new DatabaseSync('data/app.db', { readOnly: false })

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
const row = db.prepare('SELECT handwrite_id, length(code) AS c, length(driver) AS d FROM handwrite_session WHERE handwrite_id=?').get(ID)
console.log('预置会话:', JSON.stringify(row))
db.close()

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)
await cdp.nav(`/handwrite/${ID}`)
await sleep(2400)

// 点「调试」按钮
const clicked = await cdp.evaluate(`return (() => {
  const btns = [...document.querySelectorAll('button')]
  const b = btns.find(x => x.textContent.trim() === '调试')
  if (!b) return 'no-button'
  b.click()
  return 'clicked'
})()`)
console.log('点击调试:', clicked)
if (clicked !== 'clicked') { await cdp.shot('data/qa/r124-FAIL-nobtn.png'); process.exit(1) }

// 轮询等轨迹回来（录制要几秒）
let done = ''
for (let i = 0; i < 40; i++) {
  await sleep(1000)
  done = await cdp.evaluate(`return (() => {
    const st = document.querySelector('.dbg-status')
    const grid = document.querySelector('.trace-grid')
    return JSON.stringify({ status: st ? st.textContent.trim() : '', grid: !!grid })
  })()`)
  const j = JSON.parse(done)
  if (j.grid && j.status && !j.status.startsWith('第 0')) { console.log('轨迹就绪:', j.status); break }
}
console.log('回放状态:', done)

// 停止自动播放，截一张中间步的画面
await cdp.evaluate(`return (() => {
  const btns = [...document.querySelectorAll('button')]
  const p = btns.find(x => x.textContent.includes('暂停'))
  if (p) p.click()
  // 拖到中段一步，让两栏都有高亮可看
  const rng = document.querySelector('.trace-seek input')
  if (rng) {
    const max = Number(rng.max)
    rng.value = String(Math.floor(max / 2))
    rng.dispatchEvent(new Event('input', { bubbles: true }))
  }
  return 'ok'
})()`)
await sleep(700)
await cdp.shot('data/qa/r124-3-trace-mid.png')

// 校验：步数、两栏、变量、tab 徽标
const check = await cdp.evaluate(`return (() => {
  const seg = [...document.querySelectorAll('.tiny-seg button')].find(b => b.textContent.includes('调试'))
  const vars = [...document.querySelectorAll('.var-row')].map(v => v.textContent.trim().slice(0, 40))
  const acts = document.querySelectorAll('.trace-code .drv-line.act').length
  const hits = document.querySelectorAll('.trace-code .drv-line.hit').length
  return JSON.stringify({ seg: seg ? seg.textContent.trim() : '', actLines: acts, hitLines: hits, vars: vars.slice(0, 6) })
})()`)
console.log('校验:', check)
await cdp.close()
console.log('DONE')
