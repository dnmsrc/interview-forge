// 手写题 → 进关：地图上有进关入口、点进去落在同一关、返回回到地图且进度真实。
// ⏸ 暂停执行（2026-11-22）：项目闯关已暂时下线，手写列表卡片直接进工作台；
// 本脚本针对的是旧关卡入口（/handwrite/:id/map 的通电台/地图），等旧模式恢复或整套替换后再跑。
// 当前验收门禁见 docs/handwrite-authoring.md §6（r51 + r110 + coverage）。
// 用法：node scripts/qa/r57-handwrite-enter.mjs
import { Cdp, sleep } from './cdp.mjs'
const cdp = await Cdp.connect()
cdp.clearErrors()
await cdp.metrics(1444, 881)
await sleep(700)
await cdp.nav('/handwrite/fe-reactivity-from-scratch')
await sleep(1500)
await cdp.waitFor(`document.querySelectorAll('.stop').length === 9`, 20000, '9 站')

const mapInfo = await cdp.evaluate(`
  const b = document.querySelector('.enter')
  const hud = document.querySelector('.hud-prog')?.textContent?.trim()
  return JSON.stringify({
    hasEnter: !!b, text: b?.textContent?.trim() ?? '', disabled: b?.disabled ?? null,
    hud, sel: document.querySelector('.intel-title')?.textContent?.trim() ?? ''
  })
`)
console.log('地图页:', mapInfo)
await cdp.shot('data/qa/r57-map-enter.png')

// 点第 5 站看情报，再进关
await cdp.evaluate(`document.querySelectorAll('.stop')[4].click(); return 1`)
await sleep(300)
console.log('选第 5 关:', await cdp.evaluate(`
  const b = document.querySelector('.enter')
  return JSON.stringify({ text: b?.textContent?.trim(), disabled: b?.disabled ?? null, title: document.querySelector('.intel-title')?.textContent?.trim() })
`))

await cdp.evaluate(`document.querySelectorAll('.stop')[0].click(); return 1`)
await sleep(250)
await cdp.evaluate(`document.querySelector('.enter').click(); return 1`)
await sleep(1800)
const url = await cdp.evaluate(`return location.hash`)
console.log('进关后 URL:', url)
console.log('关卡页:', await cdp.evaluate(`
  return JSON.stringify({
    back: document.querySelector('.back-link')?.textContent?.trim() ?? '',
    head: document.querySelector('.lv-name')?.textContent?.trim() ?? '',
    step: document.querySelector('.now-chip')?.textContent?.trim() ?? '',
    editor: !!document.querySelector('.monaco-editor, textarea')
  })
`))
await cdp.shot('data/qa/r57-level.png')

// 返回：应回到手写地图
await cdp.evaluate(`document.querySelector('.back-link').click(); return 1`)
await sleep(1500)
console.log('返回后 URL:', await cdp.evaluate(`return location.hash`))
const back = await cdp.evaluate(`
  return JSON.stringify({ stops: document.querySelectorAll('.stop').length, hud: document.querySelector('.hud-prog')?.textContent?.trim(), enter: document.querySelector('.enter')?.textContent?.trim() })
`)
console.log('返回后地图:', back)

console.log('errors:', JSON.stringify(cdp.errors()).slice(0, 400))
await cdp.close()