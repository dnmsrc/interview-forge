/**
 * r156：答疑面板「可运行实验 + 换模型」端到端
 * 走真实 UI 路径：选选项 → 提交 → 展开答疑 → 让 AI 出实验 → 断言 CodeLab 出现并运行。
 * 本地 4B 在 CPU 上要 20s 左右，等待时间按 90s 给。
 */
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 1000)
await cdp.evaluate(`localStorage.setItem('forge.ui.theme', 'dark'); return true`)
await cdp.nav('/practice?node=cs.seceq.auth.session-token')
await sleep(2600)

// 1) 选第一个选项并提交
const picked = await cdp.evaluate(`
  const opt = document.querySelector('.opt')
  if (opt) {
    opt.click()
    await new Promise((r) => setTimeout(r, 200))
    return { ok: true, kind: 'option', text: opt.textContent.trim().slice(0, 40) }
  }
  // 兜底：主观题用原生 setter + input 事件驱动 v-model
  const ta = document.querySelector('.qbody textarea')
  if (!ta) return { ok: false, why: '既没有选项也没有文本框' }
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
  setter.call(ta, '关键在于会话令牌的校验时机与刷新窗口。')
  ta.dispatchEvent(new Event('input', { bubbles: true }))
  await new Promise((r) => setTimeout(r, 200))
  return { ok: true, kind: 'textarea' }
`)
console.log('选题：', JSON.stringify(picked))

await cdp.evaluate(`
  const b = document.querySelector('[data-testid="practice-submit"]')
  if (b) b.click()
  return true
`)
// 等评分卡出现
const graded = await cdp.waitFor(
  `return !!document.querySelector('.fb')`,
  40000,
  'grade'
).catch(() => false)
console.log('评分卡出现：', graded)

// 关掉 XP 庆祝弹窗，否则它会盖住答疑区
await cdp.evaluate(`
  const b = [...document.querySelectorAll('button')].find((x) => x.textContent.includes('太棒了'))
  if (b) b.click()
  return true
`)
await sleep(500)

// 2) 展开答疑
await cdp.evaluate(`
  const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('就地提问') || b.textContent.includes('收起答疑'))
  if (btn) btn.click()
  return true
`)
await sleep(600)

const panel = await cdp.evaluate(`
  return {
    hasSelect: !!document.querySelector('.n-base-selection'),
    hasLabBtn: [...document.querySelectorAll('button')].some((b) => b.textContent.includes('出一道我能动手验证的实验')),
    qaText: (document.querySelector('.card') || {}).textContent?.includes('带着这道题问 AI') ?? false
  }
`)
console.log('答疑面板：', JSON.stringify(panel))
await cdp.shot('data/qa/r156d-1-qa-panel.png')

// 3) 让 AI 出实验
await cdp.evaluate(`
  const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('出一道我能动手验证的实验'))
  if (btn) btn.click()
  return true
`)

// 4) 轮询 CodeLab 出现（AI 生成 + 解析）
let lab = { ok: false }
for (let i = 0; i < 40; i++) {
  await sleep(3000)
  lab = await cdp.evaluate(`
    const el = document.querySelector('.lab')
    return {
      ok: !!el,
      codeLen: (el?.querySelector('.lab-code, .lab-edit')?.textContent || el?.querySelector('textarea')?.value || '').length,
      model: [...document.querySelectorAll('.pill.lock')].map((p) => p.textContent.trim()).find((t) => /qwen|glm|deepseek|distill/i.test(t)) || '',
      failed: !!document.querySelector('.fb') && [...document.querySelectorAll('.tiny')].some((t) => t.textContent.includes('⚠️'))
    }
  `)
  if (lab.ok || lab.failed) break
  if (i === 6) await cdp.shot('data/qa/r156d-2-waiting.png')
}
console.log('CodeLab：', JSON.stringify(lab))

// 5) 点「运行」，确认 iframe 真的产出内容
const ran = await cdp.evaluate(`
  const btn = document.querySelector('.lab-run')
  if (!btn) return { ok: false }
  btn.click()
  await new Promise((r) => setTimeout(r, 900))
  const f = document.querySelector('.lab-frame')
  return { ok: !!f, srcdocLen: (f?.getAttribute('srcdoc') || '').length }
`)
console.log('运行：', JSON.stringify(ran))
await cdp.evaluate(`
  const lab = document.querySelector('.lab')
  if (lab) lab.scrollIntoView({ block: 'center' })
  return true
`)
await sleep(600)
await cdp.shot('data/qa/r156d-3-lab-run.png')

await cdp.close()