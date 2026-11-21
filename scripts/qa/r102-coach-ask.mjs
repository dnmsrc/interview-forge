/**
 * 端到端：在工作台里问一句「什么样才算写对了」，看老周给不给场景、场景能不能自动跑。
 *
 * 这一步验的是整条链路：IPC → 拼上下文 → 本地模型 → 解析场景 → vm 执行 → 面板回显。
 * 任何一段断了，界面上都会表现为「点了没反应」或「场景卡片下面空着」，所以三样都要取。
 */
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)
await cdp.nav('/handwrite/fe-deep-clone')
await sleep(2400)

const before = await cdp.evaluate("return document.querySelectorAll('.msg.coach').length")
console.log('提问前的教练消息数：', before)

// 用空态里那个按钮提问：它就是「我不知道该问什么」时的入口，最该被验
await cdp.clickText('让老周给一个场景')

const t0 = Date.now()
let st = { typing: false, coach: before, hasSc: false }
while (Date.now() - t0 < 160000) {
  st = await cdp.evaluate(`
    return {
      typing: !!document.querySelector('.typing'),
      coach: document.querySelectorAll('.msg.coach').length,
      hasSc: !!document.querySelector('.scenario'),
      failed: !!document.querySelector('.msg.coach .bubble')?.textContent?.includes?.('没连上模型')
    }
  `)
  if (st.failed || (!st.typing && st.coach > before)) break
  await sleep(900)
}
console.log('等待耗时：', Math.round((Date.now() - t0) / 1000) + 's')

const detail = await cdp.evaluate(`
  const last = [...document.querySelectorAll('.msg.coach')].pop()
  return {
    reply: last?.querySelector('.bubble')?.textContent?.trim().slice(0, 400) ?? '',
    scenario: last?.querySelector('.sc-code')?.textContent ?? '',
    runLine: last?.querySelector('.sc-run')?.textContent?.trim() ?? '',
    respCases: [...document.querySelectorAll('.case')].map(e => e.textContent.trim().slice(0, 90)),
    respErr: document.querySelector('.err-t')?.textContent ?? '',
    respLogs: [...document.querySelectorAll('.logline')].map(e => e.textContent.trim().slice(0, 80)),
    toast: [...document.querySelectorAll('.n-message__content')].map(e => e.textContent.trim()).join(' | ')
  }
`)
console.log(JSON.stringify(detail, null, 2))
await cdp.shot('data/qa/r102-asked.png')
await cdp.close()