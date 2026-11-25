// r142-browser-run.mjs —— 用户代码用浏览器 API 时，自动切到真实 Chromium 里跑
//
// 背景（用户报的）：他在工作台里运行自己写的代码，得到「运行环境里没有 document——
// 它只有纯 JS，没有浏览器 API」。根因是运行走的是 runLevel 的纯 vm 内核，
// 这跟他的写法对错无关。
//
// 修法：vm 跑完如果失败在「缺浏览器全局」上，就换一个隐藏的 Chromium 窗口重跑一遍
// （脚本拼装、断言、行号映射与单步调试器共用同一份）。
//
// ⚠️ 只在这道 scratch 空题上打字；真实在写的题一律不 fill。
import { Cdp, sleep } from './cdp.mjs'

const OUT = 'data/qa'
const ID = 'fe-reactivity-from-scratch'
const main = await Cdp.connect()
const results = []
const rec = (name, ok, detail) => {
  results.push({ ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  · ' + detail : ''}`)
}

/** 用真实 DOM：写法本身没错，缺的只是环境 */
const domCode = `
const box = document.createElement('div')
box.innerHTML = '<p>hi</p>'
const item = box.querySelector('p')
function textOf(el) { return el.textContent.trim() }
console.log('text', textOf(item))
`.trim()
const domScript = "check('能读到真实 DOM 的文本', () => { same(textOf(item), 'hi') })"
/** 纯逻辑：不该被切到浏览器 */
const pureCode = "const add = (a, b) => a + b\nconsole.log('sum', add(1, 2))"
const pureScript = "check('add 能算 1+2', () => { same(add(1, 2), 3) })"

await main.metrics(1440, 760)
await main.nav('/handwrite/' + ID)
await sleep(2000)

// 从 IPC 清成空壳，保证这是一张白纸
await main.evaluate(`await window.forge.handwrite.coachCode(${JSON.stringify(ID)}, ''); await window.forge.handwrite.coachSaveScript(${JSON.stringify(ID)}, ''); return 1;`)
await main.nav('/handwrite')
await sleep(600)
await main.nav('/handwrite/' + ID)
await sleep(1600)
await main.waitFor(`!!document.querySelector('.ce-ta')`, 15000, 'editor-mounted')

// [1] document 代码：自动切浏览器，断言真的跑绿
const r1 = await main.evaluate(`
  return await window.forge.handwrite.coachRun(${JSON.stringify(ID)}, ${JSON.stringify(domCode)}, ${JSON.stringify(domScript)})
`)
rec('用例用到 document 时切到 browser', r1?.env === 'browser', JSON.stringify({ env: r1?.env, note: r1?.envNote }))
rec('browser 里用例全部通过', r1?.cases?.length === 1 && r1.cases.every((c) => c.ok), JSON.stringify(r1?.cases))
rec('没有把「缺 document」当错误报出来', !r1?.error, r1?.error?.message)
rec('console 输出拿到了真实 DOM 文本', (r1?.logs ?? []).some((l) => /text hi/.test(l.text)), JSON.stringify((r1?.logs ?? []).map((l) => l.text)))

// [2] 纯逻辑：仍走 vm，不误切
const r2 = await main.evaluate(`
  return await window.forge.handwrite.coachRun(${JSON.stringify(ID)}, ${JSON.stringify(pureCode)}, ${JSON.stringify(pureScript)})
`)
rec('纯逻辑仍跑在 vm', r2?.env === 'vm' && !r2?.envNote, JSON.stringify({ env: r2?.env, note: r2?.envNote }))
rec('纯逻辑用例照常通过', r2?.cases?.length === 1 && r2.cases.every((c) => c.ok), JSON.stringify(r2?.cases))

// [3] 浏览器通道里的断言失败：要说清是哪条没过，而不是整体异常
const wrong = "check('故意错一条', () => { same(textOf(item), 'bye') })"
const r3 = await main.evaluate(`
  return await window.forge.handwrite.coachRun(${JSON.stringify(ID)}, ${JSON.stringify(domCode)}, ${JSON.stringify(wrong)})
`)
rec('断言失败落在那条用例上（不是整体崩）',
  r3?.env === 'browser' && r3?.cases?.length === 1 && r3.cases[0].ok === false && /bye/.test(r3.cases[0].message ?? ''),
  JSON.stringify(r3?.cases))
rec('断言失败不产生 error', !r3?.error, r3?.error?.message)

// [4] 界面路径（用户报的那条）：没有运行脚本，直接跑他自己写的 document 代码。
//     换一道没被前面步骤写脏的题，并且硬刷新——keep-alive 会复用组件内存态，
//     只靠 nav 读不到库里刚清空的值。
const ID2 = 'fe-browser-render'
const domUiCode = "const box = document.createElement('div')\nbox.innerHTML = '<p>hi</p>'\nconsole.log('text', box.querySelector('p').textContent)"
await main.evaluate(`await window.forge.handwrite.coachCode(${JSON.stringify(ID2)}, ''); await window.forge.handwrite.coachSaveScript(${JSON.stringify(ID2)}, ''); return 1`)
await main.reloadHard()
await sleep(3000)
await main.nav('/handwrite/' + ID2)
await sleep(2200)
await main.waitFor(`!!document.querySelector('.ce-ta')`, 15000, 'editor-clean')
await main.fill('.ce-ta', domUiCode)
await sleep(800)
const cleanDriver = await main.evaluate(`const s = await window.forge.handwrite.coachOpen(${JSON.stringify(ID2)}); return (s?.driver || '').length`)
rec('界面验证用的题是空场景（干净）', cleanDriver === 0, String(cleanDriver))

// toast 只有 3.5s：点击后立刻轮询，别等结果稳定了再找
const seenToasts = []
await main.evaluate(`
  const b = [...document.querySelectorAll('.pane.resp .pane-head button')].find((e) => (e.textContent || '').trim() === '运行');
  if (b) b.click();
  return !!b;
`)
for (let k = 0; k < 18; k++) {
  const t = await main.evaluate(`return [...document.querySelectorAll('.n-message')].map((e) => (e.textContent || '').trim())`)
  for (const x of t) if (x && !seenToasts.includes(x)) seenToasts.push(x)
  const done = await main.evaluate(`return !!document.querySelector('.pane.resp .bare-note') || !!document.querySelector('.pane.resp .err')`)
  if (done && k > 4) break
  await sleep(160)
}
// 日志在「输出」页签里
await main.evaluate(`const b = [...document.querySelectorAll('.pane.resp .tab, .pane.resp [role="tab"]')].find((e) => (e.textContent || '').trim() === '输出'); if (b) b.click(); return !!b;`)
await sleep(400)
const ui = await main.evaluate(`
  const p = document.querySelector('.pane.resp')
  return {
    text: (p?.innerText || '').slice(0, 500),
    logs: [...document.querySelectorAll('.pane.resp .out .logline .tx')].map((e) => e.textContent.trim()),
    bare: !!document.querySelector('.pane.resp .bare-note')
  }
`)
rec('界面真的跑出了 DOM 输出', ui.logs.some((t) => /text hi/.test(t)), JSON.stringify(ui.logs))
rec('空场景也照常出 bare 提示（不是哑键）', ui.bare, ui.bare ? 'bare-note' : ui.text.slice(0, 120))
rec('界面不再说「运行环境里没有 document」', !/运行环境里没有|没有浏览器 API/.test(ui.text), ui.text.replace(/\s+/g, ' ').slice(0, 120))
rec('界面提示说明了换过环境', seenToasts.some((t) => /浏览器/.test(t)), JSON.stringify(seenToasts).slice(0, 200))
await main.shot(`${OUT}/r142-1-browser-run.png`)

await main.close()
const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} PASS`)
if (failed.length) process.exit(1)