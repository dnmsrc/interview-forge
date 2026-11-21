/**
 * 工作台首屏：卡片点进去之后是什么样。
 * 只做两件事——截图 + 把渲染进程里的报错捞出来。控制台有错时截图再好看也不算通过。
 */
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)

await cdp.nav('/handwrite/fe-deep-clone')
await sleep(2600)

// 页面里有没有红字 / 报错块（工作台没打开时会有 .error 卡片）
const probe = await cdp.evaluate(`
  const q = (s) => document.querySelector(s)
  const text = (s) => q(s)?.textContent?.trim().slice(0, 140) ?? ''
  return {
    title: text('.whead h1'),
    brief: text('.wbrief'),
    sig: text('.wsig code'),
    paneTitles: [...document.querySelectorAll('.pane-t')].map((e) => e.textContent),
    coachName: text('.coach-id b'),
    coachFirst: text('.msg.coach .bubble'),
    emptyHint: text('.resp-empty b'),
    syntax: text('.syntax-chip') || text('.ok-chip'),
    loadError: text('.loading.error'),
    editorLines: document.querySelectorAll('.ce-ln').length,
    msgCount: document.querySelectorAll('.msg').length
  }
`)
console.log(JSON.stringify(probe, null, 2))
await cdp.shot('data/qa/r101-work.png')
await cdp.close()