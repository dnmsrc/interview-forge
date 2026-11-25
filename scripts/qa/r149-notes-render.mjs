/**
 * R149 正文渲染回归（新手视角文案）
 * ----------------------------------------------------------------------------
 * 断言：
 *   - 详情卡正文按段渲染（p 数 >= 1），段内反引号内容渲染成 <code>，不泄漏反引号
 *   - 正文不出现旧文案那种「这一块」开头
 *
 * 用法：QA_QUIET=1 QA_PORT=9223 node scripts/qa/r149-notes-render.mjs
 */
import { Cdp, sleep } from './cdp.mjs'

const assert = (ok, msg) => {
  if (!ok) throw new Error('断言失败: ' + msg)
}

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)
await cdp.nav('/atlas')
await sleep(2200)
// 全览模式：任意节点都能点，不受点亮状态限制
await cdp.evaluate(`return (() => {
  const b = [...document.querySelectorAll('.ax-seg button')].find(x => x.textContent.trim() === '全览')
  if (b) b.click()
  return !!b
})()`)
await sleep(500)

const cases = [
  ['动态与异步', 'data/qa/r149-1-dynamic.png'],
  ['Proxy 拦截', 'data/qa/r149-2-proxy.png'],
  ['文本插值', 'data/qa/r149-3-interp.png']
]

for (const [name, shot] of cases) {
  const id = await cdp.evaluate(`return __atlasNodes.find(n => n.name === ${JSON.stringify(name)})?.id ?? null`)
  assert(!!id, '找不到节点 ' + name)
  await cdp.evaluate(`__atlasFocus('${id}'); return 1`)
  await sleep(900)
  const info = await cdp.evaluate(`return JSON.stringify((() => {
    const box = document.querySelector('.ax-cd-note')
    if (!box) return null
    const ps = [...box.querySelectorAll('p')]
    return {
      paras: ps.length,
      codes: box.querySelectorAll('code').length,
      rawBacktick: box.innerText.includes('\\u0060'),
      head: ps[0]?.innerText.slice(0, 24) ?? ''
    }
  })())`)
  const o = JSON.parse(await info)
  assert(o, name + ' 没有正文区')
  assert(o.paras >= 1, name + ' 应至少一段')
  assert(o.codes >= 1, name + ' 正文应有代码片段，实际 ' + o.codes)
  assert(!o.rawBacktick, name + ' 反引号泄漏到文本：' + o.head)
  assert(!/^(这一块|它是|本质上|核心在于|共同点)/.test(o.head), name + ' 仍是总结体开头：' + o.head)
  console.log(`[${name}] 段=${o.paras} 代码=${o.codes} 开头=${o.head}`)
  await cdp.shot(shot)
}

console.log('\n✅ R149 全部通过')
await cdp.close()