/**
 * r107：看新提示词下 bot 的口气（去 AI 腔）与「不给实现」是否还守得住。
 *
 * QA_PORT=9223 QA_QUIET=1 node scripts/qa/r107-tone.mjs
 * 用隔离实例，不碰用户的数据；需要本地模型服务（127.0.0.1:1234）在跑。
 */
import { Cdp, sleep } from './cdp.mjs'

const log = (...a) => console.log('[tone]', ...a)
const cdp = await Cdp.connect()

/** 一轮提问：填输入框 → 点发送 → 等 bot 这条落地 */
async function ask(text) {
  const before = await cdp.evaluate(`return document.querySelectorAll('.msg.coach').length;`)
  await cdp.fill('.composer textarea', text)
  await sleep(150)
  await cdp.evaluate(`
    const b = [...document.querySelectorAll('button')].find((x) => (x.textContent || '').trim() === '发送');
    if (!b) return 'no';
    b.click(); return 'ok';
  `)
  // 等新的一条 coach 消息出现（模型 20-25s，给 120s）
  for (let i = 0; i < 120; i++) {
    await sleep(1000)
    const n = await cdp.evaluate(`return document.querySelectorAll('.msg.coach').length;`)
    if (n > before) break
  }
  await sleep(300)
  return cdp.evaluate(`
    const rows = [...document.querySelectorAll('.msg.coach')];
    const last = rows[rows.length - 1];
    return {
      text: last?.querySelector('.bubble')?.innerText?.trim() ?? '',
      scenario: last?.querySelector('.sc-code')?.innerText?.trim() ?? '',
      hasScenario: !!last?.querySelector('.scenario'),
      run: last?.querySelector('.sc-run')?.innerText?.trim() ?? ''
    };
  `)
}

const BAD = ['首先', '其次', '另外', '总之', '建议你', '加油', '很棒', '不错', '希望对你有帮助', '让我们一起', '作为']

try {
  // 隔离实例的默认路由是云端强档（没配 key），这里指到本地 qwen
  await cdp.evaluate(`
    await window.forge.settings.set('routing', { fastEndpointId: 'local-qwen', strongEndpointId: 'local-tutor', tutorEndpointId: 'local-tutor' });
    return 1;
  `)
  await cdp.metrics(1444, 881)
  await cdp.nav('/handwrite/fe-deep-clone')
  await cdp.waitFor("document.querySelector('.composer textarea')", 15000, '工作台')
  // 每轮测试都从干净会话开始：上一轮留下的对话会污染口气判断
  await cdp.evaluate("await window.forge.handwrite.coachReset('fe-deep-clone'); return 1;")
  await cdp.nav('/handwrite/fe-deep-clone')
  await cdp.waitFor("document.querySelector('.composer textarea')", 15000, '工作台')
  await sleep(500)

  const qs = [
    '完全不会写，从哪下手',
    '我改了副本，为什么原对象也跟着变了？',
    '我现在这样写算对了吗'
  ]
  for (const q of qs) {
    const t0 = Date.now()
    const r = await ask(q)
    const ms = Date.now() - t0
    const hits = BAD.filter((w) => r.text.includes(w))
    log(`\n问：${q}\n答（${Math.round(ms / 1000)}s）：${r.text}`)
    log(`  场景=${r.hasScenario ? '有' : '无'} 运行=${r.run || '-'} 禁语命中=${hits.length ? hits.join('/') : '无'}`)
    if (r.scenario) log('  场景脚本：\n' + r.scenario.split('\n').map((l) => '    ' + l).join('\n'))
  }
  await cdp.shot('data/qa/r107-e-tone.png')
  const errs = cdp.errors()
  log('\n渲染层报错：', errs.length ? JSON.stringify(errs.slice(0, 2)) : '无')
} catch (e) {
  log('FAIL:', e.message)
  process.exitCode = 1
} finally {
  await cdp.close()
}