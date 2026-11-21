// R79：用户提的四条教学法要求，逐条在 UI 上验。
//
//   ① 先给一个「坏掉的」场景，让人自己感受到问题（不能只是一句描述）
//   ② 问「你能想到什么办法？」，但不给答案 —— 展开前屏上不该看得到解法
//   ③ 想过之后才揭示「最朴素的办法 + 它为什么不直接够」
//   ④ 一条一层层逼近本关做法的路径，最后落到「这一关先写什么」
//
// 覆盖：手写代码 3 个项目 13 关。
// 另加一条回归：在 lv1 展开过路径，再去 lv2 —— lv2 的答案必须还是收着的
// （details 的 open 是 DOM 状态，Vue 不会自动复位；这条曾经真的漏）。
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Cdp, sleep } from './cdp.mjs'

const root = join(import.meta.dirname, '..', '..')
const cdp = await Cdp.connect(30)
const shot = (n) => cdp.shot(join(root, 'data', 'qa', n))

const HWS = ['fe-reactivity-from-scratch', 'fe-deep-clone', 'fe-this-bind']
const LEVELS = []
const EXPECT = new Map() // `project/level` → 题干，用来等「新页面真的换过来」
for (const hw of HWS) {
  const j = JSON.parse(readFileSync(join(root, 'content', 'handwrite', `${hw}.json`), 'utf8'))
  const pid = typeof j.project === 'string' ? j.project : j.project.id
  const pj = JSON.parse(readFileSync(join(root, 'content', 'projects', `${pid}.json`), 'utf8'))
  for (const l of j.levels) {
    const q = pj.levels.find((x) => x.id === l.id)?.prelude?.question ?? ''
    EXPECT.set(`${hw}/${l.id}`, q)
    LEVELS.push({ hw, lv: l.id, q })
  }
}

const probe = `return (() => {
  const q = (s) => document.querySelector(s)
  const fold = q('.pre-fold')
  return {
    prelude: !!q('.prelude'),
    question: q('.pre-q')?.textContent?.trim(),
    hasCode: (q('.pre-code code')?.textContent?.trim()?.length ?? 0) > 60,
    rows: document.querySelectorAll('.pre-row').length,
    stale: document.querySelectorAll('.pre-row.stale').length,
    note: !!q('.pre-note'),
    ask: [...document.querySelectorAll('.pre-ask li')].map((e) => e.textContent.trim()),
    foldClosed: fold ? !fold.open : null,
    // 展开前屏上「能读到」的正文：解法不该出现在里面
    readText: (q('.prelude')?.innerText || '').slice(0, 6000),
    codeOverflowX: (() => { const c = q('.pre-code code'); return c ? c.scrollWidth - c.clientWidth : null })(),
    pageOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth
  }
})()`

const probeOpen = `return (() => {
  const q = (s) => document.querySelector(s)
  return {
    items: [...document.querySelectorAll('.pre-steps > li')].map((li) => ({
      idea: li.querySelector('b')?.textContent?.trim(),
      flaw: li.querySelector('p')?.textContent?.trim()?.slice(0, 30)
    })),
    landing: q('.pre-land')?.textContent?.trim(),
    route: q('.pre-fold > summary')?.textContent?.trim()
  }
})()`

/** 等到页面换成目标关卡（题干对上）。CDP 的 nav 只改 hash，SPA 里切换有延迟；
 *  按 pathname 等是错的（这个应用是 hash 路由），只能按内容等。 */
async function waitFor(expr, ms = 9000) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    if (await cdp.evaluate(expr).catch(() => false)) return true
    await sleep(120)
  }
  return false
}

const clearRead = `try { for (const k of Object.keys(localStorage)) if (k.startsWith('forge.hw.prelude.')) localStorage.removeItem(k) } catch {}; return 1`

async function enter(hw, lv, q) {
  await cdp.evaluate(clearRead)
  await cdp.nav(`/handwrite/${hw}/${lv}`)
  return waitFor(`return (document.querySelector('.pre-q')?.textContent || '').trim() === ${JSON.stringify(q)}`)
}

await cdp.metrics(1444, 881)
const rows = []
let bad = 0

for (const { hw, lv, q } of LEVELS) {
  const arrived = await enter(hw, lv, q)
  await sleep(300)
  const closed = await cdp.evaluate(probe)

  await cdp.evaluate("document.querySelectorAll('.pre-fold > summary')[0]?.click(); return 1")
  await sleep(300)
  const open = await cdp.evaluate(probeOpen)
  // ② 展开前，任何一条解法都不该出现在屏上可读正文里
  const leaked = open.items.filter((i) => i.idea && closed.readText.includes(i.idea))
  const leak = leaked.length > 0

  const r = {
    key: `${hw}/${lv}`,
    arrived,
    q: closed.question?.slice(0, 22),
    code: closed.hasCode, rows: closed.rows, stale: closed.stale, note: closed.note,
    ask: closed.ask.length,
    foldClosed: closed.foldClosed,
    steps: open.items.length,
    eachHasFlaw: open.items.every((i) => i.idea && i.flaw),
    route: !!open.route, landing: !!open.landing,
    leak,
    overX: closed.codeOverflowX, pageX: closed.pageOverflowX
  }
  const ok = r.arrived && r.code && r.stale >= 1 && r.note && r.ask >= 2 && r.foldClosed &&
    r.steps >= 3 && r.eachHasFlaw && r.route && r.landing && !r.leak && !(r.overX > 0) && !(r.pageX > 0)
  if (!ok) bad++
  r.ok = ok
  rows.push(r)
  console.log(JSON.stringify(r))
}

// 回归：lv1 展开过 → 进 lv2，答案必须重新收起来
const q1 = EXPECT.get('fe-this-bind/lv1')
const q2 = EXPECT.get('fe-this-bind/lv2')
await enter('fe-this-bind', 'lv1', q1)
await cdp.evaluate("document.querySelectorAll('.pre-fold > summary')[0]?.click(); return 1")
await sleep(300)
await enter('fe-this-bind', 'lv2', q2)
await sleep(400)
const carry = await cdp.evaluate(`return (() => {
  const fold = document.querySelector('.pre-fold')
  const b = document.querySelector('.pre-steps li b')
  return { open: fold?.open, foldedAnswersVisible: !!(b && (document.querySelector('.prelude')?.innerText || '').includes(b.textContent.trim())) }
})()`)
console.log('折叠状态跨关回归:', JSON.stringify(carry))
if (carry.open || carry.foldedAnswersVisible) bad++

// 回归二：同一关，展开 → 去写 → 从台面底部调回第一屏，答案也要重新收起
const qr = EXPECT.get('fe-reactivity-from-scratch/lv3')
await enter('fe-reactivity-from-scratch', 'lv3', qr)
await cdp.evaluate("document.querySelectorAll('.pre-fold > summary')[0]?.click(); return 1")
await sleep(300)
await cdp.evaluate("document.querySelector('.pre-go')?.click(); return 1")
await sleep(600)
await cdp.evaluate(`(() => { const b = [...document.querySelectorAll('.tool')].find(e => e.textContent.includes('为什么这么设计')); b?.click(); return 1 })()`)
await sleep(600)
const reopen = await cdp.evaluate(`return (() => {
  const fold = document.querySelector('.pre-fold')
  const b = document.querySelector('.pre-steps li b')
  return { onPrelude: !!document.querySelector('.prelude'), open: fold?.open ?? null, answersReadable: !!(b && (document.querySelector('.prelude')?.innerText || '').includes(b.textContent.trim())) }
})()`)
console.log('同一关调回第一屏:', JSON.stringify(reopen))
if (!reopen.onPrelude || reopen.open || reopen.answersReadable) bad++

// 出三张图：展开前 / 展开后 / 新题一关
await enter('fe-reactivity-from-scratch', 'lv1', EXPECT.get('fe-reactivity-from-scratch/lv1'))
await sleep(200)
await shot('r79-closed.png')
await cdp.evaluate("document.querySelectorAll('.pre-fold > summary')[0]?.click(); return 1")
await sleep(450)
await shot('r79-open.png')
await enter('fe-deep-clone', 'lv2', EXPECT.get('fe-deep-clone/lv2'))
await sleep(200)
await shot('r79-clone-lv2.png')

console.log(`\n合计 ${rows.length} 关，不合格 ${bad}`)
await cdp.close()