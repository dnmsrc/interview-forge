/**
 * R148 学习模式引导回归
 * ----------------------------------------------------------------------------
 * 针对的反馈：学习模式全暗、不知道从哪开始；点根节点「练这个考点」抽到全库难题。
 *
 * 断言的都是行为：
 *   - 零点亮时引导条给出「第 1 阶段」和一个明确的下一步节点
 *   - 「从这里开始」必须聚焦到那个节点并打开它的详情卡
 *   - 推荐节点一定在当前可见集里（推荐一个看不见的节点等于没推荐）
 *   - 跳过本阶段会推进，并且刷新后记得
 *   - 概括层（根 / 主枝）没有自己的题时，练的是「这一支」而不是随机全库
 *
 * 用法：QA_QUIET=1 QA_PORT=9223 node scripts/qa/r148-atlas-guide.mjs
 */
import { Cdp, sleep } from './cdp.mjs'

const assert = (ok, msg) => {
  if (!ok) throw new Error('断言失败: ' + msg)
}

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)

const guide = () => cdp.evaluate('return JSON.stringify(__atlasGuide())').then(JSON.parse)
const guideText = () => cdp.evaluate("return document.querySelector('.ax-guide')?.innerText ?? ''")
const cardTitle = () => cdp.evaluate("return document.querySelector('.ax-cd-head b')?.textContent?.trim() ?? ''")
const clickIn = (sel, text) =>
  cdp.evaluate(`return (() => {
    const b = [...document.querySelectorAll('${sel}')].find(x => x.textContent.trim() === '${text}')
    if (b) b.click()
    return !!b
  })()`)

// 从干净状态进：清掉手动点亮和阶段跳过，别让上一次跑的数据影响判断
await cdp.nav('/atlas')
await sleep(2000)
await cdp.evaluate("localStorage.removeItem('atlas.manualLit.v1'); localStorage.removeItem('atlas.skippedStages.v2'); location.reload(); return 1")
await sleep(2600)

// 引导只在学习模式出现；脚本必须显式切过去，别依赖上次留下的模式
assert(await clickIn('.ax-seg button', '学习'), '找不到「学习」模式按钮')
await sleep(700)

// 1. 引导条存在，且给出阶段与下一步
const g0 = await guide()
const txt0 = await guideText()
console.log('[guide]', g0)
assert(txt0.includes('第 1 阶段'), '零点亮应停在第 1 阶段，实际: ' + txt0.slice(0, 60))
assert(g0.stage === 'f1', '阶段应为 f1，实际 ' + g0.stage)
assert(!!g0.next, '必须给出一个明确的下一步节点')
assert(txt0.includes(g0.nextName), '引导条里要写出下一步节点名')
await cdp.shot('data/qa/r148-1-guide-zero.png')

// 2. 「从这里开始」聚焦到推荐节点，并打开它的详情卡
assert(await clickIn('.ax-gd-go', '从这里开始'), '找不到「从这里开始」按钮')
await sleep(900)
const sel = await cdp.evaluate('return __atlasSel()')
assert(sel === g0.next, `点击后应选中推荐节点 ${g0.next}，实际 ${sel}`)
assert((await cardTitle()) === g0.nextName, '详情卡标题应与推荐节点一致')
await cdp.shot('data/qa/r148-2-started.png')

// 3. 推荐节点必须在当前可见集里（学习模式只画可见集）
const visible = await cdp.evaluate(`
  return (() => {
    const pts = __atlasPts
    return pts.has(__atlasGuide().next)
  })()
`)
assert(visible, '推荐的节点必须投影在画面上，否则用户看不见推荐')

// 4. 标记已学后，推荐自动推进（不能停在同一个节点上）
await clickIn('.ax-cd-mini', '标记已学')
await sleep(600)
const g1 = await guide()
assert(g1.next !== g0.next, '标记已学之后应推荐下一个节点')
console.log('[guide after mark]', g1)

// 5. 跳过本阶段 → 进入第 2 阶段，且刷新后还记得
assert(await clickIn('.ax-gd-skip', '跳过本阶段'), '找不到跳过按钮')
await sleep(500)
const g2 = await guide()
assert(g2.stage === 'f2', '跳过后应进入 f2，实际 ' + g2.stage)
assert((await guideText()).includes('第 2 阶段'), '引导条应显示第 2 阶段')
await cdp.evaluate('location.reload(); return 1')
await sleep(2600)
assert((await guide()).stage === 'f2', '跳过状态应持久化')

// 6. 概括层没有自己的题：练的是这一支，不是随机全库
const vueId = await cdp.evaluate("return __atlasNodes.find(n => n.name === 'Vue 3 全家桶').id")
await cdp.evaluate(`__atlasFocus('${vueId}'); return 1`)
await sleep(700)
const btn = await cdp.evaluate("return document.querySelector('.ax-cd-practice')?.textContent?.trim() ?? ''")
assert(btn === '练这一支的题目', '根节点应显示「练这一支的题目」，实际: ' + btn)
await cdp.shot('data/qa/r148-3-root-branch-practice.png')
await clickIn('.ax-cd-practice', '练这一支的题目')
await sleep(1200)
const hash = await cdp.evaluate('return location.hash')
assert(/\?node=fe\.vue\./.test(hash), '应带着具体考点跳练习页，实际: ' + hash)

console.log('\n✅ R148 全部通过')
await cdp.close()