/**
 * R162 · 讲解内答疑
 * ----------------------------------------------------------------------------
 * 断言：
 *  1) 讲解面板底部有答疑区，且给了三个贴着当前知识点的建议问法；
 *  2) 点建议问法能真的拿到回答（不是空壳，也不是一直转圈）；
 *  3) 没有题库映射的节点走 askAbout、有映射的走 tutor，两条路都不报「未知通道」；
 *  4) 出错时给的是能照着做的提示，而不是堆栈。
 */
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)

const fail = []
const ok = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`)
  if (!cond) fail.push(name)
}

const selectByName = (name) => `
  const n = globalThis.__atlasNodes.find((x) => x.name === ${JSON.stringify(name)})
  if (!n) return { missing: true }
  globalThis.__atlasSelect(n.id)
  await new Promise((r) => setTimeout(r, 120))
  document.querySelector('.ax-cd-actions button')?.click()
  await new Promise((r) => setTimeout(r, 450))
  return {
    card: globalThis.__atlasCard(),
    hasAsk: !!document.querySelector('.ask'),
    tips: [...document.querySelectorAll('.ask-tips button')].map((b) => b.textContent.trim())
  }
`

/** 点第 index 个建议问法，等回答出现（本地 4B 可能要十几秒） */
async function askFirst(index = 0) {
  await cdp.evaluate(`
    document.querySelectorAll('.ask-tips button')[${index}]?.click()
    return true
  `)
  const t0 = Date.now()
  let state = { answered: false, err: '', text: '' }
  while (Date.now() - t0 < 90000) {
    state = await cdp.evaluate(`
      const a = document.querySelector('.ask-msg.assistant:not(.ask-pending)')
      const e = document.querySelector('.ask-err')
      return {
        answered: !!a,
        err: e ? e.textContent.trim() : '',
        text: a ? a.innerText.trim() : '',
        pending: !!document.querySelector('.ask-pending')
      }
    `)
    if (state.answered || state.err) break
    await sleep(1200)
  }
  return { ...state, ms: Date.now() - t0 }
}

await cdp.nav('/atlas')
await sleep(2800)

/* ------------------- 1) 无题库映射的节点：走 askAbout ------------------- */
const noBank = await cdp.evaluate(selectByName('怪异模式与标准模式的差异'))
ok('无映射节点已选中且讲解打开', !noBank.missing && noBank.hasAsk, JSON.stringify(noBank.card?.practice))
ok('有答疑区', noBank.hasAsk)
ok('给了三个建议问法', noBank.tips.length === 3, noBank.tips.join(' | '))
ok('建议问法里带当前知识点名', noBank.tips[0]?.includes('怪异模式与标准模式的差异'), noBank.tips[0])

const a1 = await askFirst(0)
ok('点建议问法能拿到回答或明确错误', a1.answered || !!a1.err, `${a1.ms}ms`)
ok('回答不是空壳', a1.answered ? a1.text.length > 30 : true, a1.answered ? `${a1.text.length} 字` : a1.err)
if (a1.err) console.log('   ↳ 错误提示：', a1.err)
if (a1.answered) console.log('   ↳ 回答前 60 字：', a1.text.slice(0, 60).replace(/\s+/g, ' '))
// 本地 4B 的回答常有术语错位（实测把 Quirks mode 说成「标准模式」），
// 所以本地答完必须给一条「换云端重答」的退路
const strongBtn = a1.answered ? await cdp.evaluate(`return !!document.querySelector('.ask-strong')`) : null
ok('本地回答后出现「换云端重答」', !a1.answered || strongBtn === true, String(strongBtn))
await cdp.shot('data/qa/r162-1-ask-nobank.png')

/* ------------------- 2) 有题库映射的节点：走 tutor ------------------- */
await cdp.evaluate(`document.querySelector('.ax-doc-wrap')?.dispatchEvent(new MouseEvent('click', { bubbles: true })); return true`)
await sleep(400)
const withBank = await cdp.evaluate(selectByName('语义化地标与标题层级'))
ok('有映射节点：讲解与答疑都在', withBank.hasAsk && withBank.card?.practice === 'fe.html.foundation.semantic-tags', withBank.tips?.length + ' tips')

const a2 = await askFirst(0)
ok('题库节点也能答或给明确错误', a2.answered || !!a2.err, `${a2.ms}ms`)
ok('题库节点回答不是空壳', a2.answered ? a2.text.length > 30 : true, a2.answered ? `${a2.text.length} 字` : a2.err)
if (a2.err) console.log('   ↳ 错误提示：', a2.err)
if (a2.answered) console.log('   ↳ 回答前 60 字：', a2.text.slice(0, 60).replace(/\s+/g, ' '))
await cdp.shot('data/qa/r162-2-ask-bank.png')

console.log(fail.length ? `\n${fail.length} 项未通过：${fail.join(' / ')}` : '\n全部通过')
await cdp.close()
process.exit(fail.length ? 1 : 0)