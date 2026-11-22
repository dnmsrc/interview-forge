import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)

// ---------- 第一部分：引擎直测（不走 UI，直接调主进程 IPC） ----------
const code = `class BrowserLoop{
  constructor(){
    this.macros=[]
    this.micros=[]
    this.rafs=[]
  }
  macro(name){ this.macros.push(name) }
  micro(name){ this.micros.push(name) }
  raf(name){ this.rafs.push(name) }
  run(){
    const order=[]
    for(const m of this.macros){ order.push(m) }
    return order
  }
}`
const driver = `check('顺序', () => {
  const loop = new BrowserLoop()
  loop.macro('a')
  loop.micro('m1')
  loop.raf('r1')
  loop.macro('b')
  same(loop.run(), ['a','m1','r1','b'])
})`

const res = await cdp.evaluate(`
  const code = ${JSON.stringify(code)}
  const drv = ${JSON.stringify(driver)}
  const out = {}
  const s0 = await window.forge.handwrite.debugStart('r126-test', code, drv)
  out.start = { ok: s0.ok, pos: s0.pos && { file: s0.pos.file, line: s0.pos.line, fn: s0.pos.fn, vars: s0.pos.vars.map(v=>v.name+'='+v.value) }, note: s0.note }
  if (s0.ok && s0.pos) {
    const s1 = await window.forge.handwrite.debugStep('r126-test')
    out.step1 = { pos: s1.pos && { file: s1.pos.file, line: s1.pos.line, vars: s1.pos.vars.map(v=>v.name+'='+v.value) }, done: s1.done }
    const s2 = await window.forge.handwrite.debugStep('r126-test')
    out.step2 = { pos: s2.pos && { file: s2.pos.file, line: s2.pos.line, vars: s2.pos.vars.map(v=>v.name+'='+v.value) }, done: s2.done }
    const s3 = await window.forge.handwrite.debugStep('r126-test')
    out.step3 = { pos: s3.pos && { file: s3.pos.file, line: s3.pos.line, vars: s3.pos.vars.map(v=>v.name+'='+v.value) }, done: s3.done }
    const s4 = await window.forge.handwrite.debugSkip('r126-test')
    out.skip = { done: s4.done, logs: s4.logs.map(l=>l.text), error: s4.error && s4.error.message }
  }
  await window.forge.handwrite.debugStop('r126-test')
  return out
`)
console.log('engine =', JSON.stringify(res, null, 1))

// ---------- 第二部分：UI 验证（点真按钮，截屏） ----------
await cdp.nav('/handwrite')
await sleep(1200)
await cdp.evaluate(`
  const els=[...document.querySelectorAll('a,button,[class*=card],[class*=item]')]
  const hit=els.find(e=>(e.textContent||'').includes('事件循环'))
  if(hit){hit.click();return 'ok'} return 'not-found'
`)
await sleep(1500)

// 写入同样的 class 代码（fill 直接 set value，真换行原样进编辑器）
await cdp.fill('textarea', code)
await sleep(800)

// 点「调试」
const dbg = await cdp.evaluate(`
  const btns=[...document.querySelectorAll('button')]
  const b=btns.find(x=>(x.textContent||'').trim()==='调试')
  if(b){b.click();return 'ok'} return 'no-btn'
`)
console.log('debug btn =', dbg)
await sleep(2600)
console.log('dbg status =', await cdp.evaluate(`return document.querySelector('.dbg-status')?.textContent ?? '(none)'`))
await cdp.shot('data/qa/r126-1-start.png')

// 点「下一步」三次
for (let i = 0; i < 3; i++) {
  await cdp.evaluate(`
    const b=[...document.querySelectorAll('button')].find(x=>(x.textContent||'').trim()==='下一步 →')
    if(b){b.click();return 'ok'} return 'no-btn'
  `)
  await sleep(900)
}
console.log('status after 3 steps =', await cdp.evaluate(`return document.querySelector('.dbg-status')?.textContent ?? '(none)'`))
console.log('vars =', await cdp.evaluate(`return [...document.querySelectorAll('.var-row')].map(r=>r.textContent)`))
await cdp.shot('data/qa/r126-2-steps.png')

// 点「继续」跑到结束
await cdp.evaluate(`
  const b=[...document.querySelectorAll('button')].find(x=>(x.textContent||'').trim()==='继续 ▷')
  if(b){b.click();return 'ok'} return 'no-btn'
`)
await sleep(1500)
console.log('status after skip =', await cdp.evaluate(`return document.querySelector('.dbg-status')?.textContent ?? '(none)'`))
await cdp.shot('data/qa/r126-3-skip.png')

await cdp.close()
