import { Cdp, sleep } from './cdp.mjs'

const CODE = `class BrowserLoop{
  constructor(){
    this.macros = []
    this.micros = []
    this.rafs = []
  }
  macro(name, fn){ this.macros.push({ name, fn }) }
  micro(name){ this.micros.push(name) }
  raf(name){ this.rafs.push(name) }
  run(){
    const order = []
    for (const m of this.macros) {
      order.push(m.name)
      while (this.micros.length) order.push(this.micros.shift())
    }
    while (this.rafs.length) order.push(this.rafs.shift())
    return order
  }
}`

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)
await cdp.nav('/handwrite/fe-browser-events')
await sleep(1500)

// 1) 先跑旧场景（调 createLoop），把「场景过时」的诊断和按钮逼出来
await cdp.evaluate(`
  const bs=[...document.querySelectorAll('button')].filter(b=>(b.textContent||'').includes('跑这段'))
  if(bs.length){bs[0].click();return 1} return 0
`)
await sleep(2000)

// 2) 写一个完整的 class 实现
await cdp.fill('textarea', CODE)
await sleep(600)

// 3) 点「按我的代码重出场景」
await cdp.clickText('按我的代码重出场景')
console.log('clicked adapt again')

// 等 bot 回复并出场景卡
let got = false
for (let i = 0; i < 60; i++) {
  await sleep(2000)
  const st = await cdp.evaluate(`
    const n = [...document.querySelectorAll('button')].filter(b=>(b.textContent||'').includes('跑这段')).length
    const busy = [...document.querySelectorAll('button')].some(b=>b.disabled && (b.textContent||'').includes('发送'))
    return n >= 2 && !busy
  `)
  if (st) { got = true; break }
}
console.log('new scenario card =', got)
await cdp.shot('data/qa/r125-5-class-scenario.png')

// 看新场景脚本内容是否用了 BrowserLoop
console.log('script uses class =', await cdp.evaluate(`
  const pre=[...document.querySelectorAll('pre,code')]
  const hit=pre.find(p=>(p.textContent||'').includes('BrowserLoop') || (p.textContent||'').includes('new '))
  return hit ? hit.textContent.slice(0,200) : '(not found)'
`))

// 跑最新场景
await cdp.evaluate(`
  const bs=[...document.querySelectorAll('button')].filter(b=>(b.textContent||'').includes('跑这段'))
  bs[bs.length-1].click(); return 1
`)
await sleep(2500)
await cdp.shot('data/qa/r125-6-run-class.png')
console.log('panel err =', await cdp.evaluate(`return document.querySelector('.err-t')?.textContent ?? '(no error)'`))
console.log('cases =', await cdp.evaluate(`
  return [...document.querySelectorAll('.case')].map(e=>(e.querySelector('.case-name')?.textContent??'')+(e.className.includes('ok')?'✓':'✗')).join(' | ') || '(none)'
`))
await cdp.close()
