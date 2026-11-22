import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)

// 列表页 → 点进「事件循环」那张卡
await cdp.nav('/handwrite')
await sleep(1200)
const clicked = await cdp.evaluate(`
  const els=[...document.querySelectorAll('a,button,[class*=card],[class*=item]')]
  const hit=els.find(e=>(e.textContent||'').includes('事件循环'))
  if(hit){hit.click();return 'ok'} return 'not-found'
`)
console.log('enter card =', clicked)
await sleep(1500)
console.log('route =', await cdp.evaluate(`return location.hash`))

// 把代码换成 class 版（模拟用户换了写法）
await cdp.fill('textarea', 'class BrowserLoop{\n  constructor(){\n  }\n}')
await sleep(600)

// 点「跑这段」（聊天里旧场景卡）或运行面板的「运行」
const ran = await cdp.evaluate(`
  const btns=[...document.querySelectorAll('button')]
  const card=btns.find(b=>(b.textContent||'').includes('跑这段'))
  if(card){card.click();return 'scenario-card'}
  const run=btns.find(b=>(b.textContent||'').trim()==='运行')
  if(run){run.click();return 'panel-run'}
  return 'no-btn'
`)
console.log('run via =', ran)
await sleep(2000)
await cdp.shot('data/qa/r125-2-stale-error.png')

console.log('adapt button =', await cdp.evaluate(
  `return !![...document.querySelectorAll('button')].find(b=>(b.textContent||'').includes('按我的代码重出场景'))`
))
console.log('diag title =', await cdp.evaluate(
  `return document.querySelector('.err-t')?.textContent ?? '(none)'`
))
await cdp.close()
