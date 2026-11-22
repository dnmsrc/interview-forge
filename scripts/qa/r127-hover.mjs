import { Cdp, sleep } from './cdp.mjs'

/**
 * r127：调试悬停取值。
 * 1) 调试停在一帧上，鼠标悬停变量 → 编辑器里浮出这一帧的值（不是下方面板）
 * 2) 属性链（loop.macros）走主进程 evaluateOnCallFrame
 * 3) 结束后把该题代码还原成 NULL——QA 不能再往真库里留测试代码（r126 踩过）
 */
const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)
await cdp.reloadHard()
await cdp.nav('/handwrite')
await sleep(1500)
await cdp.evaluate(`
  const els=[...document.querySelectorAll('a,button,[class*=card],[class*=item]')]
  const hit=els.find(e=>(e.textContent||'').includes('事件循环'))
  if(hit){hit.click();return 'ok'} return 'not-found'
`)
await sleep(1800)

const code = `class BrowserLoop{
  constructor(){ this.macros=[] }
  macro(n){ this.macros.push(n) }
  run(){ return this.macros.join(',') }
}
const loop = new BrowserLoop()
loop.macro('a')
loop.macro('b')
console.log(loop.run())`
await cdp.fill('textarea', code)
await sleep(900)

const clicked = await cdp.evaluate(`
  const b=[...document.querySelectorAll('button')].find(x=>(x.textContent||'').trim()==='调试')
  if(b){b.click();return 'ok'} return 'no-btn'
`)
console.log('debug btn =', clicked)
await cdp.waitFor(`!!document.querySelector('.dbg-bar')`, 15000, 'dbg-bar')

// 悬停坐标：第 7 行的 loop（列 0-4）。等宽字体实测字符宽，别猜
const probe = await cdp.evaluate(`
  const ta=document.querySelector('.ce-ta')
  const r=ta.getBoundingClientRect()
  const cs=getComputedStyle(ta)
  const s=document.createElement('span')
  s.textContent='MMMMMMMMMM'
  s.style.cssText='position:absolute;visibility:hidden;white-space:pre;font:'+cs.font
  document.body.appendChild(s)
  const cw=s.getBoundingClientRect().width/10
  s.remove()
  return JSON.stringify({ left:r.left, top:r.top, cw, lh:parseFloat(cs.lineHeight), pt:parseFloat(cs.paddingTop), pl:parseFloat(cs.paddingLeft) })
`)
const g = JSON.parse(probe)
const hoverAt = (line, col) => ({
  x: Math.round(g.left + g.pl + col * g.cw + g.cw / 2),
  y: Math.round(g.top + g.pt + (line - 1) * g.lh + g.lh / 2)
})

async function hoverAndReport(line, col, label) {
  const p = hoverAt(line, col)
  const hit = await cdp.evaluate(`return (document.elementFromPoint(${p.x}, ${p.y})?.className ?? 'null')`)
  await cdp.cmd('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y })
  await sleep(500)
  const tip = await cdp.evaluate(`return document.querySelector('.ce-vartip')?.textContent ?? '(none)'`)
  console.log(label, '→', tip, '  @', hit)
  return tip
}

// 主进程取值直测：绕过悬停 UI，单验 evaluateOnCallFrame 这条腿（要在暂停态调用）
async function inspect(expr) {
  const r = await cdp.evaluate(`return window.forge.handwrite.debugInspect('fe-browser-events', ${JSON.stringify(expr)})`)
  console.log('inspect', expr, '→', JSON.stringify(r))
}

// 步进到第 7 行（loop 已初始化）——中间会走进 constructor，按状态行号等，不数步数
async function stepUntil(needle, max = 8) {
  for (let i = 0; i < max; i++) {
    const st = await cdp.evaluate(`return document.querySelector('.dbg-status')?.textContent ?? ''`)
    if (st.includes(needle)) return st
    await cdp.evaluate(`[...document.querySelectorAll('button')].find(x=>(x.textContent||'').trim()==='下一步 →')?.click()`)
    await sleep(1100)
  }
  return await cdp.evaluate(`return document.querySelector('.dbg-status')?.textContent ?? ''`)
}
// 第 2 步停进 constructor：悬停 this.macros（真正的成员链）；关键字 return 不该浮
console.log('status =', await stepUntil('第 2 行'))
await hoverAndReport(2, 24, 'hover this.macros')
await hoverAndReport(4, 3, 'hover return    ')
await cdp.shot('data/qa/r127-1-hover-this.png')

// 回到顶层第 7 行：悬停 loop（快照零延迟路径）+ 主进程直测属性链
console.log('status =', await stepUntil('第 7 行'))
await hoverAndReport(7, 2, 'hover loop      ')
await inspect('loop')
await inspect('loop.macros')
await inspect('loop.macros.length')
await inspect('1 + 1')
await cdp.shot('data/qa/r127-2-hover-loop.png')

// 进 macro 体：悬停参数 n（快照路径）
console.log('status =', await stepUntil('第 3 行'))
await inspect('n')
await hoverAndReport(3, 8, 'hover n (cdp)   ')
// 合成事件对照：绕过 CDP 输入管线，直接在 textarea 上派发 mousemove
const syn = await cdp.evaluate(`
  const p = ${JSON.stringify(hoverAt(3, 8))}
  const ta = document.querySelector('.ce-ta')
  ta.dispatchEvent(new MouseEvent('mousemove', { clientX: p.x, clientY: p.y, bubbles: true }))
  return 'ok'
`)
await sleep(500)
console.log('hover n (synthetic)', syn, '→', await cdp.evaluate(`return document.querySelector('.ce-vartip')?.textContent ?? '(none)'`))
await cdp.shot('data/qa/r127-3-hover-n.png')

// 收尾：调试会话关掉 + 把测试代码从真库里清掉（QA 不留痕，r126 踩过）
await cdp.evaluate(`[...document.querySelectorAll('button')].find(x=>(x.textContent||'').trim().includes('停止'))?.click()`)
await sleep(800)
await cdp.close()
const { DatabaseSync } = await import('node:sqlite')
const db = new DatabaseSync('data/app.db')
const r = db.prepare("UPDATE handwrite_session SET code = NULL WHERE handwrite_id = 'fe-browser-events'").run()
db.close()
console.log('qa done, code restored:', r.changes === 1)
