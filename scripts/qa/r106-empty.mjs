/**
 * 空壳起点：代码什么都没写，问「什么样才算写对了」。
 *
 * 这一屏最容易被做坏——场景脚本一调 deepClone 就 ReferenceError 或拿到 undefined，
 * 如果界面只报「代码跑出了一处异常」，用户会以为是自己弄坏了什么。
 * 要看的是：诊断有没有把「你还没写函数」讲清楚，场景卡片有没有绿/红结论，
 * 以及「从头再来」之后编辑器是不是真的回到空壳。
 */
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)
await cdp.nav('/handwrite/fe-deep-clone')
await sleep(2200)

await cdp.evaluate("await window.forge.handwrite.coachReset('fe-deep-clone'); return 1")
await cdp.reloadHard(2800)

const startCode = await cdp.evaluate("return document.querySelector('.ed-scroll textarea')?.value ?? ''")
console.log('起点代码：', JSON.stringify(startCode))

// 提问（用空态按钮，和真实用户第一次进来点的是同一个）
await cdp.clickText('让老周给一个场景')
const t0 = Date.now()
while (Date.now() - t0 < 160000) {
  const st = await cdp.evaluate("return { typing: !!document.querySelector('.typing'), n: document.querySelectorAll('.msg.coach').length }")
  if (!st.typing && st.n >= 2) break
  await sleep(800)
}
console.log('等待：', Math.round((Date.now() - t0) / 1000) + 's')

const detail = await cdp.evaluate(`
  const last = [...document.querySelectorAll('.msg.coach')].pop()
  return {
    reply: last?.querySelector('.bubble')?.textContent?.trim().slice(0, 300) ?? '',
    scenario: last?.querySelector('.sc-code')?.textContent ?? '',
    scRun: last?.querySelector('.sc-run')?.textContent?.trim() ?? '',
    errTitle: document.querySelector('.err-t')?.textContent ?? '',
    errReason: document.querySelector('.err-reason')?.textContent ?? '',
    errFix: document.querySelector('.err-fix')?.textContent ?? '',
    cases: [...document.querySelectorAll('.case')].map(e => e.textContent.trim().slice(0, 100)),
    logs: [...document.querySelectorAll('.logline')].map(e => e.textContent.trim().slice(0, 80)),
    tab: document.querySelector('.tiny-seg button.on')?.textContent?.trim() ?? ''
  }
`)
console.log(JSON.stringify(detail, null, 2))
await cdp.shot('data/qa/r106-empty.png')

// 「从头再来」两次点击：第一次只是亮红等确认，第二次才清
await cdp.clickText('从头再来')
await sleep(300)
const armed = await cdp.evaluate("return [...document.querySelectorAll('.whead .btn')].map(e=>e.textContent.trim()).join(' | ')")
console.log('点一次后：', armed)
await cdp.close()