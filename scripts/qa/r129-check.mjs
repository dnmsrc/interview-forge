// r129 验收：折叠 / 行内报错 / 全绿成果 / 输入框自增高 / 时间与通过状态
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
try {
  await cdp.metrics(1444, 881)
  await cdp.nav('/handwrite/fe-browser-events')
  await sleep(3000)

  // 1) 基本情况：代码在、折叠把手在、全绿横幅在、顶栏秒表在
  const st = await cdp.evaluate(`return (() => {
    const q = (s) => document.querySelector(s)
    return {
      foldHandles: document.querySelectorAll('.ce-fold').length,
      winBanner: !!q('.win'),
      timer: q('.wtimer')?.textContent?.trim() ?? '',
      passed: q('.wpassed')?.textContent?.trim() ?? '',
      foldActive: !!q('.ce-fold.is-open'),
      codeLines: document.querySelectorAll('.ce-ln').length
    }
  })()`)
  console.log('state:', JSON.stringify(st))
  await cdp.shot('data/qa/r129-1-base.png')

  // 2) 折叠：点第一个把手，看行数变化 + 标记文字
  await cdp.evaluate(`return (() => { const el = document.querySelector('.ce-fold'); el && el.click(); return !!el })()`) 
  await sleep(500)
  const folded = await cdp.evaluate(`return (() => {
    const q = (s) => document.querySelector(s)
    const ta = q('.ce-ta')
    return {
      lns: document.querySelectorAll('.ce-ln').length,
      marker: q('.ce-foldmark')?.textContent?.trim() ?? '',
      taReadonly: ta?.readOnly === true,
      taLen: ta?.value.length ?? -1,
      model: document.querySelector('.ce') ? 'ok' : ''
    }
  })()`)
  console.log('folded:', JSON.stringify(folded))
  await cdp.shot('data/qa/r129-2-folded.png')

  // 3) 折叠态点编辑器 → 必须自动展开并恢复可编辑
  await cdp.evaluate(`return (() => { const el = document.querySelector('.ce-ta'); el && el.click(); return 1 })()`)
  await sleep(400)
  const unfolded = await cdp.evaluate(`return (() => {
    const ta = document.querySelector('.ce-ta')
    return { lns: document.querySelectorAll('.ce-ln').length, readOnly: ta?.readOnly === true }
  })()`)
  console.log('unfolded:', JSON.stringify(unfolded))

  // 4) 输入框自增高：灌 6 行文本，量高度变化
  const grow = await cdp.evaluate(`return (() => {
    const ta = document.querySelector('.composer textarea')
    if (!ta) return { err: 'no textarea' }
    const before = ta.getBoundingClientRect().height
    ta.value = '第一行\\n第二行\\n第三行\\n第四行\\n第五行\\n第六行'
    ta.dispatchEvent(new Event('input', { bubbles: true }))
    return { before }
  })()`)
  await sleep(400)
  const grown = await cdp.evaluate(`return (() => {
    const ta = document.querySelector('.composer textarea')
    return { height: Math.round(ta.getBoundingClientRect().height) }
  })()`)
  console.log('grow:', JSON.stringify({ ...grow, ...grown }))
  await cdp.shot('data/qa/r129-3-composer.png')

  // 5) 行内报错：往代码里塞一个语法错，等语法检查（220ms 防抖）后看行内气泡
  await cdp.evaluate(`return (() => {
    const ta = document.querySelector('.ce-ta')
    ta.readOnly = false
    ta.focus()
    ta.value = ta.value.replace('return this.callOrder', 'return this.callOrder(')
    ta.dispatchEvent(new Event('input', { bubbles: true }))
    return 1
  })()`)
  await sleep(1400)
  const diag = await cdp.evaluate(`return (() => {
    const q = (s) => document.querySelector(s)
    const bubble = q('.ce-diag')
    const tip = q('.ce-diagtip')
    return {
      bubbles: document.querySelectorAll('.ce-diag').length,
      first: bubble?.textContent?.trim()?.slice(0, 60) ?? '',
      hasTip: !!tip,
      errBand: document.querySelectorAll('.ce-band.err').length
    }
  })()`)
  console.log('diag:', JSON.stringify(diag))
  await cdp.shot('data/qa/r129-4-inline-error.png')

  // 6) 外部状态：回列表看卡片是否「写成了 · 共花 7 分钟」
  await cdp.nav('/handwrite')
  await sleep(2200)
  const card = await cdp.evaluate(`return (() => {
    const cards = [...document.querySelectorAll('.hcard')]
    const c = cards.find((x) => x.textContent.includes('手写事件循环'))
    return { text: c?.querySelector('.hstat')?.textContent?.trim() ?? '(没找到)', total: cards.length }
  })()`)
  console.log('card:', JSON.stringify(card))
  await cdp.shot('data/qa/r129-5-list-status.png')
} finally {
  await cdp.close()
}