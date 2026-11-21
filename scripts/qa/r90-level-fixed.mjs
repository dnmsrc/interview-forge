// r90：做题页补全后——顶栏动作、抬头、检查点、气泡
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)
await cdp.reloadHard(3000)
await cdp.nav('/handwrite/fe-deep-clone/lv1')
await sleep(2600)

const info = await cdp.evaluate(`return {
  hash: location.hash,
  brief: !!document.querySelector('.brief'),
  editor: !!document.querySelector('.cm-editor') || !!document.querySelector('.ce-edit'),
  ignite: document.querySelector('.ignite')?.innerText.replace(/\\n/g, ' '),
  reset: !!document.querySelector('.reset'),
  tour: !!document.querySelector('.tour'),
  head: document.querySelector('.head')?.innerText.replace(/\\n/g, ' | '),
  chks: document.querySelectorAll('.chk').length,
  headH: Math.round(document.querySelector('.head')?.getBoundingClientRect().height ?? 0)
}`)
console.log('level', JSON.stringify(info, null, 1))
await cdp.shot('data/qa/r90-a-level.png')

// 点亮一次
await cdp.evaluate(`document.querySelector('.ignite').click(); return 1`)
await sleep(2600)
const ran = await cdp.evaluate(`return {
  state: document.querySelector('.ignite')?.innerText.replace(/\\n/g, ' '),
  chkOk: document.querySelectorAll('.chk.ok').length,
  chkBad: document.querySelectorAll('.chk.bad').length,
  bubble: !!document.querySelector('.bubble'),
  bubbleText: document.querySelector('.bubble')?.innerText.replace(/\\n/g, ' | ').slice(0, 160)
}`)
console.log('ran', JSON.stringify(ran, null, 1))
await cdp.shot('data/qa/r90-b-ran.png')

// 提示卡片（hover 那颗 info）
await cdp.evaluate(`document.querySelector('.head-info').dispatchEvent(new MouseEvent('mouseenter', { bubbles: false })); return 1`)
await sleep(400)
console.log('note', await cdp.evaluate(`return !!document.querySelector('.note-card')`))
await cdp.shot('data/qa/r90-c-note.png')

// 重置下拉
await cdp.evaluate(`document.querySelector('.reset').click(); return 1`)
await sleep(300)
console.log('resetPop', await cdp.evaluate(`return !!document.querySelector('.reset-pop')`))
await cdp.shot('data/qa/r90-d-reset.png')

await cdp.close()