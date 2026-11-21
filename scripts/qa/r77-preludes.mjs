// R77：九关的进关第一屏都要有。
// ⏸ 暂停执行（2026-11-22）：项目闯关已暂时下线，手写列表卡片直接进工作台；
// 本脚本针对的是旧关卡入口（/handwrite/:id/map 的通电台/地图），等旧模式恢复或整套替换后再跑。
// 当前验收门禁见 docs/handwrite-authoring.md §6（r51 + r110 + coverage）。
//
// 前一版只有 lv1 写了 prelude（先看它怎么坏），lv2~lv9 一进关就是编辑器 ——
// 于是「为什么这一关存在」这件事，只有第 1 关讲了。这一版把九屏补齐，且必须连成链：
// 上一关的成果，在下一关的场景里不够用。
//
// 验五件事：
//   ① 每一关第一次进来，先给坏场景，不直接进编辑器
//   ② 场景代码不横向溢出（它是等宽文本，最长那行决定要不要滚）
//   ③ 三个问题 + 逼近路径 + 收口都在屏上，不用先展开才看得到问题
//   ④ 展开「逼近路径」和「真实思考过程」，内容非空
//   ⑤ 点「开始写」进台面，底部还能把这一屏调回来
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Cdp, sleep } from './cdp.mjs'

const root = join(import.meta.dirname, '..', '..')
const cdp = await Cdp.connect(30)
const shot = (n) => cdp.shot(join(root, 'data', 'qa', n))

const HW = 'fe-reactivity-from-scratch'
// 关卡清单从内容文件读：以后加关不用改这个脚本，漏写 prelude 的关会自己冒出来
const LEVELS = JSON.parse(readFileSync(join(root, 'content', 'handwrite', `${HW}.json`), 'utf8')).levels.map((l) => l.id)

const probe = `return (() => {
  const q = (s) => document.querySelector(s);
  const code = q('.pre-code code');
  return {
    prelude: !!q('.prelude'),
    question: q('.pre-q')?.textContent?.trim(),
    rows: document.querySelectorAll('.pre-row').length,
    stale: document.querySelectorAll('.pre-row.stale').length,
    note: q('.pre-note')?.textContent?.trim()?.slice(0, 40),
    ask: document.querySelectorAll('.pre-ask li').length,
    route: q('.pre-fold > summary')?.textContent?.trim(),
    folds: document.querySelectorAll('.pre-fold > summary').length,
    approach: document.querySelectorAll('.pre-steps li').length,
    landing: q('.pre-land')?.textContent?.trim()?.slice(0, 30),
    stepDots: document.querySelectorAll('.step-dot').length,
    igniteOff: q('.ignite')?.disabled ?? null,
    goal: q('.goal h2')?.textContent?.trim(),
    codeOverflowX: code ? code.scrollWidth - code.clientWidth : null,
    pageOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    tools: [...document.querySelectorAll('.foot-tools .tool')].map(e => e.textContent.trim())
  }
})()`

await cdp.metrics(1444, 881)

const rows = []
for (const id of LEVELS) {
  // 清「已读」：这一屏只在第一次进这一关时出现
  await cdp.evaluate(`try { for (const k of Object.keys(localStorage)) if (k.startsWith('forge.hw.prelude.')) localStorage.removeItem(k) } catch {}; return 1`)
  await cdp.nav(`/handwrite/${HW}/${id}`)
  await sleep(1900)
  const s1 = await cdp.evaluate(probe)

  // 展开「这条路怎么一步步逼到这儿」+「真实思考过程」
  await cdp.evaluate("document.querySelectorAll('.pre-fold > summary')[0]?.click(); await new Promise(r => setTimeout(r, 300)); return 1")
  await cdp.evaluate("(() => { const s = document.querySelectorAll('.pre-fold > summary')[1]; if (s) s.click(); return 1 })()")
  await sleep(600)
  const s2 = await cdp.evaluate(`return {
    steps: document.querySelectorAll('.pre-steps li').length,
    thinks: document.querySelectorAll('.pre-think').length,
    preOverflowY: (() => { const p = document.querySelector('.prelude'); return p ? p.scrollHeight - p.clientHeight : null })()
  }`)

  rows.push({ id, ...s1, ...s2 })
  console.log(id, JSON.stringify({ prelude: s1.prelude, q: s1.question, rows: s1.rows, stale: s1.stale, ask: s1.ask, steps: s2.steps, thinks: s2.thinks, route: s1.route, overX: s1.codeOverflowX, dots: s1.stepDots, igniteOff: s1.igniteOff, goal: s1.goal }))

  if (id === 'lv2' || id === 'lv5' || id === 'lv9') await shot(`r77-${id}.png`)
}

// 窄屏：最长的那屏（lv1、lv2 代码 11 行）在最窄的窗口里会不会横滚
await cdp.evaluate(`try { for (const k of Object.keys(localStorage)) if (k.startsWith('forge.hw.prelude.')) localStorage.removeItem(k) } catch {}; return 1`)
await cdp.metrics(1080, 800)
await cdp.nav(`/handwrite/${HW}/lv2`)
await sleep(1800)
console.log('窄屏 lv2:', JSON.stringify(await cdp.evaluate(`return { prelude: !!document.querySelector('.prelude'), codeOverflowX: (() => { const c = document.querySelector('.pre-code code'); return c ? c.scrollWidth - c.clientWidth : null })(), pageOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth, sceneOverflowY: (() => { const s = document.querySelector('.pre-scene'); return s ? s.scrollHeight - s.clientHeight : null })() }`)))
await shot('r77-lv2-narrow.png')

// 进台面 → 刷新不再拦 → 底部能调回来（用 lv6 验，它是有分支清理的那一关）
await cdp.metrics(1444, 881)
await cdp.nav(`/handwrite/${HW}/lv6`)
await sleep(1700)
await cdp.evaluate("document.querySelector('.pre-go')?.click(); await new Promise(r => setTimeout(r, 900)); return 1")
await sleep(600)
const bench = await cdp.evaluate(probe)
console.log('进台面:', JSON.stringify({ prelude: bench.prelude, stepDots: bench.stepDots, igniteOff: bench.igniteOff, goal: bench.goal, tools: bench.tools }))

await cdp.evaluate("location.reload(); return 1")
await sleep(2600)
console.log('刷新后:', JSON.stringify(await cdp.evaluate("return { prelude: !!document.querySelector('.prelude'), goal: document.querySelector('.goal h2')?.textContent?.trim() }")))

await cdp.evaluate(`(() => { const b = [...document.querySelectorAll('.foot-tools .tool')].find(e => e.textContent.includes('为什么这么设计')); b?.click(); return 1 })()`)
await sleep(800)
console.log('调回第一屏:', JSON.stringify(await cdp.evaluate("return { prelude: !!document.querySelector('.prelude'), q: document.querySelector('.pre-q')?.textContent?.trim() }")))
await shot('r77-lv6-back.png')

const bad = rows.filter((r) => !r.prelude || !r.question || r.ask !== 2 || r.steps < 3 || r.thinks < 2 || (r.codeOverflowX ?? 0) > 1 || r.igniteOff !== true || (r.pageOverflowX ?? 0) > 1 || !r.route || (r.id !== 'lv1' && /Proxy/.test(r.route)))
console.log(bad.length ? `✗ 不合格：${JSON.stringify(bad, null, 1)}` : '✓ 九关第一屏全部合格')
console.log('console errors:', cdp.consoleErrors.slice(0, 5))
await cdp.close()