/**
 * 端到端（第二轮）：写一段「半对」的深拷贝，跑场景，再问老周「我写得怎么样」。
 *
 * 验的是陪练循环的后半段：
 *   - 用户代码进 vm、场景跑出绿；
 *   - 追问之后，老周会不会挑一个「这种写法扛不住」的场景来压（而不是夸一句就完）；
 *   - 新场景能不能自动跑、红在哪儿。
 *
 * 这段实现刻意只处理对象：数组会被拷成 {}，循环引用会爆栈。
 * 好的教练不该只看当前这个场景绿了就过关。
 */
import { Cdp, sleep } from './cdp.mjs'

const CODE = `function deepClone(value) {
  if (value === null || typeof value !== 'object') return value
  const out = {}
  for (const key of Object.keys(value)) {
    out[key] = deepClone(value[key])
  }
  return out
}
`

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)
await cdp.nav('/handwrite/fe-deep-clone')
await sleep(2400)

// 把半对实现填进编辑器（触发 input 让 v-model 与防抖保存都走一遍）
await cdp.evaluate(`
  const ta = document.querySelector('.ed-scroll textarea')
  if (!ta) return 'no-textarea'
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
  setter.call(ta, ${JSON.stringify(CODE)})
  ta.dispatchEvent(new Event('input', { bubbles: true }))
  return 'ok'
`)
await sleep(700)

// 重跑上一次场景（AI 上一轮给的 deepClone 拷贝场景）
await cdp.clickText('运行')
await sleep(2200)

const afterRun = await cdp.evaluate(`
  return {
    cases: [...document.querySelectorAll('.case')].map(e => e.textContent.trim().slice(0, 100)),
    err: document.querySelector('.err-t')?.textContent ?? '',
    syntax: document.querySelector('.syntax-chip')?.textContent ?? '语法没问题'
  }
`)
console.log('跑完之后：', JSON.stringify(afterRun, null, 2))

// 追问：代码改了，看看现在怎么样
const before = await cdp.evaluate("return document.querySelectorAll('.msg.coach').length")
await cdp.evaluate(`
  const ta = document.querySelector('.composer textarea')
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
  setter.call(ta, '我照着写了，你看看现在怎么样？')
  ta.dispatchEvent(new Event('input', { bubbles: true }))
  return 1
`)
await sleep(300)
await cdp.clickText('发送')

const t0 = Date.now()
let st = { typing: false, coach: before }
while (Date.now() - t0 < 160000) {
  st = await cdp.evaluate(`
    return {
      typing: !!document.querySelector('.typing'),
      coach: document.querySelectorAll('.msg.coach').length,
      failed: [...document.querySelectorAll('.msg.coach .bubble')].pop()?.textContent?.includes('没连上模型') ?? false
    }
  `)
  if (st.failed || (!st.typing && st.coach > before)) break
  await sleep(900)
}
console.log('等待耗时：', Math.round((Date.now() - t0) / 1000) + 's')

const detail = await cdp.evaluate(`
  const last = [...document.querySelectorAll('.msg.coach')].pop()
  return {
    reply: last?.querySelector('.bubble')?.textContent?.trim().slice(0, 500) ?? '',
    scenario: last?.querySelector('.sc-code')?.textContent ?? '',
    runLine: last?.querySelector('.sc-run')?.textContent?.trim() ?? '',
    panelCases: [...document.querySelectorAll('.case')].map(e => e.textContent.trim().slice(0, 110)),
    panelErr: document.querySelector('.err-t')?.textContent ?? ''
  }
`)
console.log(JSON.stringify(detail, null, 2))
await cdp.shot('data/qa/r103-review.png')
await cdp.close()