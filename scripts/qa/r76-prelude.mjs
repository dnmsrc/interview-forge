// R76：第 1 关进关第一屏（先看它怎么坏）。
// 验四件事：① 第一次进关先给坏场景，不直接进编辑器；② 三层答案默认收起、展开就地长；
// ③ 点「开始写」进台面，刷新后不再拦；④ 台面底部能把这一屏调回来。
import { join } from 'node:path'
import { Cdp, sleep } from './cdp.mjs'

const root = join(import.meta.dirname, '..', '..')
const cdp = await Cdp.connect(30)
const shot = (n) => cdp.shot(join(root, 'data', 'qa', n))

await cdp.metrics(1444, 881)

const probe = `return (() => {
  const q = (s) => document.querySelector(s);
  return {
    hash: location.hash,
    prelude: !!q('.prelude'),
    kicker: q('.pre-kicker')?.textContent?.trim(),
    question: q('.pre-q')?.textContent?.trim(),
    rows: [...document.querySelectorAll('.pre-row')].map(e => e.textContent.trim()),
    staleRows: document.querySelectorAll('.pre-row.stale').length,
    note: q('.pre-note')?.textContent?.trim(),
    ask: [...document.querySelectorAll('.pre-ask li')].map(e => e.textContent.trim()),
    folds: [...document.querySelectorAll('.pre-fold > summary')].map(e => e.textContent.trim()),
    openFolds: document.querySelectorAll('.pre-fold[open]').length,
    approach: [...document.querySelectorAll('.pre-steps li b')].map(e => e.textContent.trim()),
    landing: q('.pre-land')?.textContent?.trim()?.slice(0, 60),
    stepDots: document.querySelectorAll('.step-dot').length,
    igniteOff: q('.ignite')?.disabled ?? null,
    goal: q('.goal h2')?.textContent?.trim(),
    tools: [...document.querySelectorAll('.foot-tools .tool')].map(e => e.textContent.trim())
  }
})()`

await cdp.nav('/handwrite')
await sleep(1600)

// 清掉「已读」标记：这一屏只在第一次进这一关时出现
await cdp.evaluate(`try { for (const k of Object.keys(localStorage)) if (k.startsWith('forge.hw.prelude.')) localStorage.removeItem(k) } catch {}; return 1`)

await cdp.evaluate("document.querySelector('.hcard')?.click(); await new Promise(r => setTimeout(r, 1000)); return 1")
await cdp.evaluate("document.querySelectorAll('.lv')[0]?.click(); await new Promise(r => setTimeout(r, 700)); return 1")
await cdp.evaluate("document.querySelector('.enter')?.click(); await new Promise(r => setTimeout(r, 1800)); return 1")
await sleep(900)

console.log('① 进关第一屏:', JSON.stringify(await cdp.evaluate(probe), null, 1))
await shot('r76-a-prelude.png')

// 展开「这条路怎么一步步逼到 Proxy」
await cdp.evaluate("document.querySelectorAll('.pre-fold > summary')[0]?.click(); await new Promise(r => setTimeout(r, 500)); return 1")
await sleep(500)
await shot('r76-b-approach.png')
console.log('② 展开后:', JSON.stringify(await cdp.evaluate(probe), null, 1))

// 展开「我当时真实的思考过程」
await cdp.evaluate("document.querySelectorAll('.pre-fold > summary')[1]?.click(); await new Promise(r => setTimeout(r, 500)); return 1")
await sleep(500)
await shot('r76-c-thinking.png')
console.log('③ thinking 段数:', await cdp.evaluate("return document.querySelectorAll('.pre-think').length"))

// 进台面
await cdp.evaluate("document.querySelector('.pre-go')?.click(); await new Promise(r => setTimeout(r, 900)); return 1")
await sleep(700)
console.log('④ 进台面:', JSON.stringify(await cdp.evaluate(probe), null, 1))
await shot('r76-d-bench.png')

// 刷新：已读标记生效，不该再拦
await cdp.evaluate("location.reload(); return 1")
await sleep(2600)
console.log('⑤ 刷新后:', JSON.stringify(await cdp.evaluate(probe), null, 1))

// 从底部调回来
await cdp.evaluate(`(() => { const b = [...document.querySelectorAll('.foot-tools .tool')].find(e => e.textContent.includes('为什么这么设计')); b?.click(); return 1 })()`)
await sleep(800)
console.log('⑥ 调回第一屏:', JSON.stringify(await cdp.evaluate("return { prelude: !!document.querySelector('.prelude'), q: document.querySelector('.pre-q')?.textContent?.trim() }")))

console.log('console errors:', cdp.consoleErrors.slice(0, 5))
await cdp.close()