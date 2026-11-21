// r91：动一次笔再通电——检查点染色 + 气泡反馈是否还活着
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)
await cdp.reloadHard(3000)
await cdp.nav('/handwrite/fe-deep-clone/lv1')
await sleep(2600)

// 往编辑器里写一版会失败的实现
const typed = await cdp.evaluate(`
  const ta = document.querySelector('.ce-ta')
  if (!ta) return 'no-textarea'
  const code = ta.value.replace(/function deepClone\\(value\\) \\{[\\s\\S]*\\}$/, 'function deepClone(value) {\\n  return value\\n}')
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
  setter.call(ta, code)
  ta.dispatchEvent(new Event('input', { bubbles: true }))
  return code.slice(-60)
`)
console.log('typed', JSON.stringify(typed))
await sleep(600)

await cdp.evaluate(`document.querySelector('.ignite').click(); return 1`)
await sleep(3200)
const r = await cdp.evaluate(`return {
  chkOk: document.querySelectorAll('.chk.ok').length,
  chkBad: document.querySelectorAll('.chk.bad').length,
  bubble: !!document.querySelector('.bubble'),
  bubbleText: document.querySelector('.bubble')?.innerText.replace(/\\n/g, ' | ').slice(0, 200),
  ignite: document.querySelector('.ignite')?.innerText.replace(/\\n/g, ' '),
  marks: document.querySelectorAll('.ce-mark, .ce-line-err').length
}`)
console.log('after', JSON.stringify(r, null, 1))
await cdp.shot('data/qa/r91-a-ran.png')

await cdp.close()