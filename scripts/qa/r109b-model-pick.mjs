// R109b：验证「换模型」下拉 + 每题选择持久化 + 降级提示条的排版
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.init()
await cdp.metrics(1444, 881)
const id = 'fe-deep-clone'

await cdp.nav(`/handwrite/${id}`)
await sleep(2400)

// 1) 打开下拉
await cdp.clickSel('.model-pick')
await sleep(700)
await cdp.shot('data/qa/r109-3-picker.png')

// 2) 选内置答疑模型（这题之后就不用降级了）
await cdp.clickText('本地答疑·Qwen3.8-4B')
await sleep(900)
await cdp.shot('data/qa/r109-4-picked.png')

// 3) 刷新页面：每题的选择应该还在
await cdp.nav('/today')
await sleep(500)
await cdp.nav(`/handwrite/${id}`)
await sleep(2400)
const label = await cdp.evaluate(`return document.querySelector('.coach-id span')?.textContent ?? ''`)
console.log('刷新后模型标签：', label)

// 4) 切回「跟随设置」，再发一句验证降级提示条
await cdp.clickSel('.model-pick')
await sleep(600)
await cdp.clickText('跟随设置')
await sleep(800)

await cdp.fill('.composer textarea', '那我要先写什么函数壳？')
await sleep(200)
await cdp.clickText('发送')
for (let i = 0; i < 60; i++) {
  await sleep(1000)
  const busy = await cdp.evaluate(`return document.querySelector('.typing') ? 1 : 0`)
  if (!busy) break
}
await sleep(500)
await cdp.shot('data/qa/r109-5-tip.png')

console.log('控制台错误：', cdp.consoleErrors.slice(0, 5))
await cdp.close()