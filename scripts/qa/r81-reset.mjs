// r81：台面里的「重置」两档验证
import { Cdp, sleep } from '../../scripts/qa/cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)
await cdp.evaluate(`try { localStorage.setItem('forge.hw.prelude.mini-deep-clone.lv1','1') } catch {}; return 1`)

await cdp.nav('/handwrite/fe-deep-clone/lv1')
await sleep(2600)

const start = await cdp.evaluate(`return document.querySelector('.ce-ta')?.value ?? null`)
console.log('① 进关代码：', JSON.stringify(start))

// 模拟学了一半：改一行
await cdp.evaluate(`(() => {
  const ta = document.querySelector('.ce-ta')
  ta.value = ta.value.replace('if(!value) return value', 'if(!value) return value\\n  if (Array.isArray(value)) return value.slice()')
  ta.dispatchEvent(new Event('input', { bubbles: true }))
  return ta.value
})()`)
await sleep(400)
const dirty = await cdp.evaluate(`return document.querySelector('.ce-ta')?.value ?? null`)
await cdp.shot('data/qa/r81-a-dirty.png')

// 打开重置下拉
await cdp.evaluate(`document.querySelector('.reset')?.click(); return 1`)
await sleep(350)
const menu = await cdp.evaluate(`return {
  pop: !!document.querySelector('.reset-pop'),
  items: [...document.querySelectorAll('.reset-pop button')].map(b => b.innerText.replace(/\\s+/g,' ').trim())
}`)
await cdp.shot('data/qa/r81-b-menu.png')

// 点「回到这一步开头」
await cdp.evaluate(`document.querySelectorAll('.reset-pop button')[0]?.click(); return 1`)
await sleep(700)
const after = await cdp.evaluate(`return {
  code: document.querySelector('.ce-ta')?.value ?? null,
  toast: [...document.querySelectorAll('.n-message')].map(n => n.innerText.trim()).join(' | ')
}`)
await cdp.shot('data/qa/r81-c-reset.png')

// 什么都没改就点通电：应该有明确反馈，不是静默
await cdp.evaluate(`document.querySelector('.ignite')?.click(); return 1`)
await sleep(900)
const idle = await cdp.evaluate(`return {
  toast: [...document.querySelectorAll('.n-message')].map(n => n.innerText.trim()).join(' | ')
}`)
await cdp.shot('data/qa/r81-d-idle.png')

console.log('② 改动后：', JSON.stringify(dirty))
console.log('③ 下拉：', JSON.stringify(menu))
console.log('④ 重置后：', JSON.stringify(after), '与起点一致：', after.code === start)
console.log('⑤ 空跑通电：', JSON.stringify(idle))
await cdp.close()