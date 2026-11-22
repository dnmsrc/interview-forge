// r129f：确认恢复后的工作台（代码在、对话在、状态卡 4/3、没有测试残留）
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
try {
  await cdp.metrics(1444, 881)
  await cdp.nav('/handwrite/fe-browser-events')
  await sleep(3200)
  const st = await cdp.evaluate(`return (() => {
    const q = (s) => document.querySelector(s)
    const ta = q('.ce-ta')
    return {
      codeLen: ta ? ta.value.length : -1,
      codeHead: (ta ? ta.value : '').slice(0, 34),
      msgs: document.querySelectorAll('.msg').length,
      users: document.querySelectorAll('.msg.user').length,
      stats: q('.coach-stats') ? q('.coach-stats').textContent.replace(/\\s+/g, ' ').trim().slice(0, 90) : '',
      headState: q('.whead') ? q('.whead').textContent.replace(/\\s+/g, ' ').trim().slice(0, 60) : '',
      scenarios: document.querySelectorAll('.scenario').length,
      hasPrepText: document.body.innerText.includes('按你现在的类名写了这两段')
    }
  })()`)
  console.log('restored:', JSON.stringify(st))
  await cdp.shot('data/qa/r129-8-restored.png')
} finally {
  await cdp.close()
}