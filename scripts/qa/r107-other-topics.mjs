/**
 * 另外两道题的「第一次进门」：this 绑定（三个函数）和响应式（两个函数）。
 *
 * 深拷贝那条链路已经跑通了，这里要验的是「契约写得对不对」：
 * this-bind 要交付 myCall / myApply / myBind 三个函数，响应式要交付 reactive + effect。
 * 如果 AI 只记住 entry 一个名字，它给的场景会调不到另外两个，面板就是满屏 ReferenceError。
 */
import { Cdp, sleep } from './cdp.mjs'

const CASES = [
  { id: 'fe-this-bind', hint: '我完全不知道从哪下手，先给我一个最小的场景让我跑。' },
  { id: 'fe-reactivity-from-scratch', hint: '什么样才算一个响应式？先用一个场景让我看看。' }
]

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)

for (const c of CASES) {
  await cdp.nav(`/handwrite/${c.id}`)
  await sleep(2400)
  const head = await cdp.evaluate(`
    return {
      title: document.querySelector('.whead h1')?.textContent ?? '',
      sig: document.querySelector('.wsig code')?.textContent ?? '',
      start: document.querySelector('.ed-scroll textarea')?.value ?? '',
      err: document.querySelector('.loading.error')?.textContent ?? ''
    }
  `)
  console.log(`\n=== ${c.id} ===`)
  console.log(JSON.stringify(head, null, 2))

  await cdp.evaluate(`
    const ta = document.querySelector('.composer textarea')
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
    setter.call(ta, ${JSON.stringify(c.hint)})
    ta.dispatchEvent(new Event('input', { bubbles: true }))
    return 1
  `)
  await sleep(250)
  await cdp.clickText('发送')

  const t0 = Date.now()
  while (Date.now() - t0 < 160000) {
    const st = await cdp.evaluate("return { typing: !!document.querySelector('.typing'), n: document.querySelectorAll('.msg.coach').length }")
    if (!st.typing && st.n >= 2) break
    await sleep(800)
  }
  const res = await cdp.evaluate(`
    const last = [...document.querySelectorAll('.msg.coach')].pop()
    return {
      reply: last?.querySelector('.bubble')?.textContent?.trim().slice(0, 260) ?? '',
      scenario: last?.querySelector('.sc-code')?.textContent ?? '',
      scRun: last?.querySelector('.sc-run')?.textContent?.trim() ?? '',
      errTitle: document.querySelector('.err-t')?.textContent ?? '',
      cases: [...document.querySelectorAll('.case')].map(e => e.textContent.trim().slice(0, 110))
    }
  `)
  console.log(`耗时 ${Math.round((Date.now() - t0) / 1000)}s`)
  console.log(JSON.stringify(res, null, 2))
  await cdp.shot(`data/qa/r107-${c.id}.png`)
}

await cdp.close()