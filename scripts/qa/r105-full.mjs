/**
 * 完整一轮陪练（清空 → 问场景 → 填代码 → 跑 → 追问 → 新场景 → 跑）。
 *
 * 这条链路上每一段都要有回显，所以取四样东西：
 *   1) 第一轮场景跑出来的结果（代码还是空壳，应该红：函数返回 undefined）
 *   2) 半对实现跑第一轮场景的结果（应该绿：对象拷对了）
 *   3) 追问后老周给的新场景（应该压数组/循环引用）
 *   4) 新场景跑半对实现的结果（应该红，且红因说清楚）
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

async function navWork() {
  await cdp.nav('/handwrite/fe-deep-clone')
  await sleep(2200)
}

async function ask(text) {
  const before = await cdp.evaluate("return document.querySelectorAll('.msg.coach').length")
  await cdp.evaluate(`
    const ta = document.querySelector('.composer textarea')
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
    setter.call(ta, ${JSON.stringify(text)})
    ta.dispatchEvent(new Event('input', { bubbles: true }))
    return 1
  `)
  await sleep(250)
  await cdp.clickText('发送')
  const t0 = Date.now()
  while (Date.now() - t0 < 160000) {
    const st = await cdp.evaluate(`
      return {
        typing: !!document.querySelector('.typing'),
        coach: document.querySelectorAll('.msg.coach').length,
        failed: [...document.querySelectorAll('.msg.coach .bubble')].pop()?.textContent?.includes('没连上模型') ?? false
      }
    `)
    if (st.failed || (!st.typing && st.coach > before)) break
    await sleep(800)
  }
  return Math.round((Date.now() - t0) / 1000)
}

async function readLast() {
  return cdp.evaluate(`
    const last = [...document.querySelectorAll('.msg.coach')].pop()
    return {
      reply: last?.querySelector('.bubble')?.textContent?.trim().slice(0, 420) ?? '',
      scenario: last?.querySelector('.sc-code')?.textContent ?? '',
      runLine: last?.querySelector('.sc-run')?.textContent?.trim() ?? '',
      panelCases: [...document.querySelectorAll('.case')].map(e => e.textContent.trim().slice(0, 120)),
      panelErr: document.querySelector('.err-t')?.textContent ?? ''
    }
  `)
}

async function setCode(text) {
  await cdp.evaluate(`
    const ta = document.querySelector('.ed-scroll textarea')
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
    setter.call(ta, ${JSON.stringify(text)})
    ta.dispatchEvent(new Event('input', { bubbles: true }))
    return 1
  `)
  await sleep(600)
}

// 从干净的会话开始：上一轮测试留下的代码和对话会干扰判断
await navWork()
await cdp.evaluate("await window.forge.handwrite.coachReset('fe-deep-clone'); return 1")
await navWork()

console.log('\n=== 第 1 轮：空壳代码，问什么算写对了 ===')
const t1 = await ask('什么样才算 deepClone 写对了？先给我一个场景。')
console.log('耗时', t1 + 's')
const r1 = await readLast()
console.log(JSON.stringify(r1, null, 2))
await cdp.shot('data/qa/r105-a-empty.png')

console.log('\n=== 第 2 轮：填半对实现，重跑同一个场景 ===')
await setCode(CODE)
await cdp.clickText('运行')
await sleep(1800)
const r2 = await cdp.evaluate(`
  return {
    cases: [...document.querySelectorAll('.case')].map(e => e.textContent.trim().slice(0, 120)),
    err: document.querySelector('.err-t')?.textContent ?? ''
  }
`)
console.log(JSON.stringify(r2, null, 2))

console.log('\n=== 第 3 轮：追问「我写得怎么样」 ===')
const t3 = await ask('我照着写了，你看看现在怎么样？')
console.log('耗时', t3 + 's')
const r3 = await readLast()
console.log(JSON.stringify(r3, null, 2))
await cdp.shot('data/qa/r105-b-review.png')

await cdp.close()