// R75：第 1 关重做成「先撞墙再选型」5 步之后，走一遍教学链条。
// 看四件事：进关有没有「这一步要回答什么」→ 第 1 步的假绿 → 第 2 步被打脸 → 气泡三层能逐层展开。
import { join } from 'node:path'
import { Cdp, sleep } from './cdp.mjs'

const root = join(import.meta.dirname, '..', '..')
const cdp = await Cdp.connect(20)
const shot = (name) => cdp.shot(join(root, 'data', 'qa', name))

await cdp.metrics(1444, 881)

await cdp.nav('/handwrite')
await sleep(1500)
await cdp.evaluate("document.querySelector('.hcard')?.click(); await new Promise(r => setTimeout(r, 1000)); return 1")
await cdp.evaluate("document.querySelectorAll('.lv')[0]?.click(); await new Promise(r => setTimeout(r, 600)); return 1")
await cdp.evaluate("document.querySelector('.enter')?.click(); await new Promise(r => setTimeout(r, 1600)); return 1")
// 进关第一屏（先看它怎么坏）之后才进台面；本脚本只关心台面，直接跳过
await cdp.evaluate("document.querySelector('.pre-go')?.click(); await new Promise(r => setTimeout(r, 900)); return 1")
console.log('进入：', await cdp.evaluate('return location.hash'))
await sleep(900)

const probe = `return (() => {
  const b = document.querySelector('.bubble');
  return {
    step: document.querySelector('.goal-step')?.textContent?.trim(),
    goal: document.querySelector('.goal h2')?.textContent?.trim(),
    aim: document.querySelector('.goal-aim')?.textContent?.trim(),
    foot: document.querySelector('.foot-text')?.textContent?.trim(),
    bubble: !!b,
    head: document.querySelector('.bubble-head')?.textContent?.trim(),
    name: document.querySelector('.bubble-name')?.textContent?.trim(),
    tabs: [...document.querySelectorAll('.bubble-tabs button')].map(e => e.textContent.trim()),
    layers: {
      diag: document.querySelector('.bubble-diag')?.textContent?.trim() || null,
      how: document.querySelector('.bubble-how')?.textContent?.trim() || null
    },
    block: !!document.querySelector('.ce-block'),
    bands: document.querySelectorAll('.ce-band.err').length
  }
})()`

const typeCode = (code) => cdp.evaluate(`
  const ta = document.querySelector('.ce-ta');
  ta.value = ${JSON.stringify(code)};
  ta.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'x' }));
  return 1
`)

// 1) 进关：标题下面有没有那行问题
console.log('进关：', JSON.stringify(await cdp.evaluate(probe)))
await shot('r75-a-enter.png')

// 2) 第 1 步：写最笨的版本 → 假绿
const skeleton = await cdp.evaluate('return document.querySelector(".ce-ta").value')
const step1 = skeleton.replace(/function reactive\(target\) \{[^}]*\}/, 'function reactive(target) {\n  return target\n}')
await typeCode(step1)
await sleep(300)
await cdp.evaluate("document.querySelector('.ignite').click(); await new Promise(r => setTimeout(r, 2400)); return 1")
console.log('第1步跑绿：', JSON.stringify(await cdp.evaluate(probe)))
await shot('r75-b-step1-green.png')

// 3) 接到下一步 → 第 2 步还是 return target → 被打脸
await cdp.evaluate("document.querySelector('.act')?.click(); await new Promise(r => setTimeout(r, 900)); return 1")
const s2 = await cdp.evaluate(probe)
console.log('第2步进入：', JSON.stringify(s2))
await cdp.evaluate("document.querySelector('.ignite').click(); await new Promise(r => setTimeout(r, 2400)); return 1")
console.log('第2步跑红：', JSON.stringify(await cdp.evaluate(probe)))
await shot('r75-c-step2-red.png')

// 4) 气泡第二层：为什么
await cdp.evaluate("[...document.querySelectorAll('.bubble-tabs button')].find(b => b.textContent.includes('为什么'))?.click(); return 1")
await sleep(260)
console.log('展开为什么：', JSON.stringify(await cdp.evaluate(probe)))
await shot('r75-d-why.png')

// 5) 第三层：怎么写
await cdp.evaluate("[...document.querySelectorAll('.bubble-tabs button')].find(b => b.textContent.includes('怎么写'))?.click(); return 1")
await sleep(260)
console.log('展开怎么写：', JSON.stringify(await cdp.evaluate(probe)))
await shot('r75-e-how.png')

await cdp.close()