// R109c：设置页「连不上怎么办」新配置的外观
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.init()
await cdp.metrics(1444, 881)
await cdp.nav('/settings')
await sleep(2600)
// 脚本前面直接用 IPC 改过库里的路由，但 renderer 的 store 只在首次 boot 时拉一次设置，
// 不重载就会看到旧快照。真实用户走设置页保存（saveEndpoints 会 loadSettings），没有这个问题。
await cdp.reloadHard(3000)
await cdp.evaluate(`document.querySelector('[data-testid="fallback-switch"]')?.scrollIntoView({ block: 'center' }); return 1`)
await sleep(600)
await cdp.shot('data/qa/r109-6-settings.png')

// 关掉降级再看一眼（配置项要能真正关掉）
const enabled = await cdp.evaluate(`
  const s = await window.forge.settings.all()
  return s.fallback
`)
console.log('当前降级配置：', JSON.stringify(enabled))
console.log('控制台错误：', cdp.consoleErrors.slice(0, 5))
await cdp.close()