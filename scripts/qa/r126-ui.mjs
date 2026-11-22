import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)

// 硬刷新清掉 KeepAlive 里上一轮的旧状态（旧 dbg / dbgBusy）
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

// 点「调试」→ 轮询等控制条出现（debugStart 要起隐藏窗口，给足时间）
const clicked = await cdp.evaluate(`
  const b=[...document.querySelectorAll('button')].find(x=>(x.textContent||'').trim()==='调试')
  if(b){b.click();return 'ok'} return 'no-btn:'+[...document.querySelectorAll('button')].map(x=>(x.textContent||'').trim()).filter(t=>t.includes('调试')||t.includes('启动')).join('|')
`)
console.log('debug btn =', clicked)
const appeared = await cdp.waitFor(`!!document.querySelector('.dbg-bar')`, 15000, 'dbg-bar')
console.log('dbg-bar =', appeared)
console.log('status =', await cdp.evaluate(`return document.querySelector('.dbg-status')?.textContent ?? '(none)'`))
await cdp.shot('data/qa/r126-1-start.png')

// 下一步 ×3：每点一次，status 里的行号必须推进
for (let i = 0; i < 3; i++) {
  const s = await cdp.evaluate(`
    const b=[...document.querySelectorAll('button')].find(x=>(x.textContent||'').trim()==='下一步 →')
    if(b){b.click();return 'ok'} return 'no-btn'
  `)
  await sleep(1100)
  console.log('step', i + 1, s, '=', await cdp.evaluate(`return document.querySelector('.dbg-status')?.textContent ?? '(none)'`))
}
console.log('vars =', JSON.stringify(await cdp.evaluate(`return [...document.querySelectorAll('.var-row')].map(r=>r.textContent)`)))
await cdp.shot('data/qa/r126-2-steps.png')

// 继续 → 跑到结束
const skipRet = await cdp.evaluate(`
  const btns=[...document.querySelectorAll('button')]
  const b=btns.find(x=>(x.textContent||'').trim()==='继续 ▷')
  if(b){b.click();return 'ok'} return 'no-btn:' + btns.map(x=>(x.textContent||'').trim()).filter(t=>t.includes('继续')||t.includes('▷')).join('|')
`)
console.log('skip btn =', skipRet)
await sleep(2500)
console.log('after skip =', await cdp.evaluate(`return document.querySelector('.dbg-status')?.textContent ?? '(none)'`))
await cdp.shot('data/qa/r126-3-skip.png')

await cdp.close()
