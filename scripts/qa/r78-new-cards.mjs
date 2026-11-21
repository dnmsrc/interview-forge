// R78：新加的两道基础手写题（深拷贝 / this 绑定）要真的能用。
//
// 验四件事：
//   ① 手写代码页一共三道题，新两张卡片在列表里，标签正确
//   ② 两道新题的关卡地图能进去，进关先给「先看它怎么坏」的第一屏
//   ③ 第一屏点「开始写」能进台面，步数 = 内容里的 stages（2 步）
//   ④ 项目闯关里也能看到这两个新项目（同一份内容，两个入口）
import { join } from 'node:path'
import { Cdp, sleep } from './cdp.mjs'

const root = join(import.meta.dirname, '..', '..')
const cdp = await Cdp.connect(30)
const shot = (n) => cdp.shot(join(root, 'data', 'qa', n))

await cdp.metrics(1444, 881)
await cdp.nav('/handwrite')
await sleep(1800)

const cards = await cdp.evaluate(`return {
  count: document.querySelectorAll('.hcard').length,
  cards: [...document.querySelectorAll('.hcard')].map(e => ({
    title: e.querySelector('.hc-title')?.textContent?.trim(),
    source: e.querySelector('.hc-source')?.textContent?.trim(),
    tags: [...e.querySelectorAll('.tag, .htag, .hc-tag')].map(t => t.textContent.trim())
  }))
}`)
console.log('① 手写题列表:', JSON.stringify(cards, null, 1))
await shot('r78-cards.png')

// 逐题进去看第一屏
for (const [title, wantLv, shotName] of [['手写深拷贝', 'lv2', 'r78-deep-clone'], ['手写 this 绑定', 'lv2', 'r78-this-bind']]) {
  await cdp.nav('/handwrite')
  await sleep(1400)
  await cdp.evaluate(`(() => { const c = [...document.querySelectorAll('.hcard')].find(e => e.textContent.includes(${JSON.stringify(title)})); c?.click(); return 1 })()`)
  await sleep(1200)
  const detail = await cdp.evaluate(`return {
    title: document.querySelector('h1, .hd-title')?.textContent?.trim(),
    levels: document.querySelectorAll('.stop').length
  }`)
  await cdp.evaluate(`(() => { const l = [...document.querySelectorAll('.lv')].find(e => e.textContent.includes('${wantLv === 'lv2' ? 'bind' : '循环'}') || [...document.querySelectorAll('.lv')][1]); l?.click(); return 1 })()`)
  await sleep(900)
  await cdp.evaluate("document.querySelector('.enter')?.click(); await new Promise(r => setTimeout(r, 1800)); return 1")
  await sleep(700)
  const s1 = await cdp.evaluate(`return {
    hash: location.hash,
    prelude: !!document.querySelector('.prelude'),
    question: document.querySelector('.pre-q')?.textContent?.trim(),
    route: document.querySelector('.pre-fold > summary')?.textContent?.trim(),
    steps: document.querySelectorAll('.pre-ask li').length,
    approach: document.querySelectorAll('.pre-steps li').length
  }`)
  console.log(`② ${title}:`, JSON.stringify(detail), '→', JSON.stringify(s1))
  await cdp.evaluate("document.querySelectorAll('.pre-fold > summary')[0]?.click(); await new Promise(r => setTimeout(r, 400)); return 1")
  await sleep(400)
  await shot(`${shotName}.png`)
  await cdp.evaluate("document.querySelector('.pre-go')?.click(); await new Promise(r => setTimeout(r, 1000)); return 1")
  await sleep(600)
  console.log(`③ ${title} 进台面:`, JSON.stringify(await cdp.evaluate(`return {
    dots: document.querySelectorAll('.step-dot').length,
    goal: document.querySelector('.goal h2')?.textContent?.trim(),
    prelude: !!document.querySelector('.prelude')
  }`)))
}

// 项目闯关里也应有这两个新项目
await cdp.nav('/projects')
await sleep(1800)
const proj = await cdp.evaluate(`return [...document.querySelectorAll('.pcard, .card')].map(e => e.textContent.match(/手写深拷贝|手写 call|手写 call \\/ apply \\/ bind|手写深拷贝：从能拷到拷得对|手写 call \\/ apply \\/ bind/)?.[0]).filter(Boolean)`)
console.log('④ 项目闯关里的新项目:', JSON.stringify(proj))
await shot('r78-projects.png')

console.log('console errors:', cdp.consoleErrors.slice(0, 5))
await cdp.close()