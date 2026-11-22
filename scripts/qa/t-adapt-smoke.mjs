#!/usr/bin/env node
/**
 * 「运行前自动按当前代码重出场景」的端到端自检（需要已起实例）。
 *
 * 用一个本地假端点（不出网）冒充模型，两条路径都验：
 *   1) 旧场景用了沙箱没有的 setTimeout → 自动重出 → 按新场景再跑 → adapted:true；
 *   2) 60 秒内再点一次 → 只返回冷却说明（adapted:false），不再花模型调用。
 * 同时断言：自动重出**不落对话消息**、不动状态卡，只把 session.driver 换成新场景。
 *
 * 用法：QA_QUIET=1 QA_PORT=9227 node scripts/qa/t-adapt-smoke.mjs
 */
import http from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { Cdp } from './cdp.mjs'

const FAKE_PORT = 18932
const root = join(import.meta.dirname, '..', '..')
const dbPath = join(root, 'data', 'app.db')

const NEW_SCENARIO = "check('qa 重出后能跑', () => { same(1 + 1, 2) })"
const STALE_DRIVER = "check('旧场景', () => { setTimeout(() => {}, 0) })"

let failed = 0
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`)
  if (!ok) failed++
}

/** 假端点：流式吐 SSE（停止自检用同一套），非流式回一段带 ```scenario 围栏的正文 */
const srv = http.createServer((req, res) => {
  let raw = ''
  req.on('data', (c) => { raw += c })
  req.on('end', () => {
    if (!String(req.url ?? '').endsWith('/chat/completions')) { res.writeHead(404).end(); return }
    let stream = false
    try { stream = JSON.parse(raw || '{}').stream === true } catch { /* 不是 JSON 就当非流式 */ }
    if (!stream) {
      const content = `换成同步断言就对了：\n\n\`\`\`scenario\n${NEW_SCENARIO}\n\`\`\``
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        model: 'qa-fake', choices: [{ message: { content }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 20 }
      }))
      return
    }
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
    const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`)
    send({ choices: [{ delta: { content: '好的' } }] })
    send({ choices: [{ delta: {}, finish_reason: 'stop' }] })
    res.write('data: [DONE]\n\n')
    res.end()
  })
})
await new Promise((r) => srv.listen(FAKE_PORT, '127.0.0.1', r))

const db = new DatabaseSync(dbPath)
db.exec('PRAGMA busy_timeout=8000')
const cdp = await Cdp.connect()
let originalEndpoints = null
let originalRouting = null
let originalFallback = null
let id = null
let hadSession = false
try {
  await cdp.waitFor('Boolean(window.forge?.handwrite)', 25000, 'preload 桥接就绪')
  const cards = await cdp.evaluate('return await window.forge.handwrite.list();')
  const existing = new Set(
    db.prepare('SELECT handwrite_id FROM handwrite_session').all().map((r) => String(r.handwrite_id)))
  id = (cards ?? []).map((c) => String(c.id)).find((x) => !existing.has(x)) ?? String(cards[0].id)
  hadSession = existing.has(id)
  console.log(`  测试题：${id}（假端点 127.0.0.1:${FAKE_PORT}，不出网）`)

  originalEndpoints = await cdp.evaluate("return await window.forge.settings.get('ai.endpoints');")
  // 顺手关掉端点降级：假端点一挂就立刻失败，不会顺着兜底链去连真实端点
  originalFallback = await cdp.evaluate("return await window.forge.settings.get('ai.fallback');")
  // 自适应调用走「这道题存的端点 → 设置里的 strong 路由 → role=strong 第一个」。
  // 这道题是新会话（没存端点），所以必须把 strong 路由临时指到假端点，否则会打到真模型。
  originalRouting = await cdp.evaluate("return await window.forge.settings.get('ai.routing');")
  await cdp.evaluate(`
    const list = (await window.forge.settings.get('ai.endpoints')) ?? []
    const fake = {
      id: 'qa-fake-json', label: 'QA 假端点（自适应）', baseUrl: 'http://127.0.0.1:${FAKE_PORT}/v1',
      model: 'qa-fake', role: 'strong', enabled: true, local: true, temperature: 0, maxTokens: 4096
    }
    await window.forge.settings.set('endpoints', [fake, ...list.filter((e) => e.id !== 'qa-fake-json')])
    await window.forge.settings.set('routing', { ...(await window.forge.settings.get('ai.routing')), strongEndpointId: 'qa-fake-json' })
    await window.forge.settings.set('fallback', { enabled: false, order: [] })
    return true
  `)

  await cdp.evaluate(`return await window.forge.handwrite.coachOpen(${JSON.stringify(id)});`)
  const before = {
    msgs: db.prepare('SELECT COUNT(*) n FROM handwrite_msg WHERE handwrite_id=?').get(id).n,
    state: db.prepare('SELECT state FROM handwrite_session WHERE handwrite_id=?').get(id)?.state ?? null
  }

  // ---------- 1. 自动重出这条主路径 ----------
  const first = await cdp.evaluate(`
    return await window.forge.handwrite.coachRunAdaptive(
      ${JSON.stringify(id)}, '', ${JSON.stringify(STALE_DRIVER)})
  `)
  check('适配判定命中并自动重出（adapted:true）', first?.adapted === true, JSON.stringify(first?.adapted))
  check('返回值带 adaptNote 说明', typeof first?.adaptNote === 'string' && first.adaptNote.length > 0, String(first?.adaptNote))
  check('driver 已换成模型新给的场景', String(first?.driver ?? '').includes('qa 重出后能跑'), String(first?.driver ?? '').slice(0, 80))
  check('新场景跑出来是全绿', Array.isArray(first?.cases) && first.cases.length > 0 && first.cases.every((c) => c.ok),
    JSON.stringify(first?.cases))
  const row1 = db.prepare('SELECT driver, code FROM handwrite_session WHERE handwrite_id=?').get(id)
  check('session.driver 已落成新场景', String(row1?.driver ?? '').includes('qa 重出后能跑'))

  const after1 = {
    msgs: db.prepare('SELECT COUNT(*) n FROM handwrite_msg WHERE handwrite_id=?').get(id).n,
    state: db.prepare('SELECT state FROM handwrite_session WHERE handwrite_id=?').get(id)?.state ?? null
  }
  check('自动重出没有落对话消息', after1.msgs === before.msgs, `${before.msgs} → ${after1.msgs}`)
  check('自动重出没有改状态卡', after1.state === before.state, String(after1.state))

  // ---------- 2. 60 秒冷却：再点一次不应再花模型调用 ----------
  const second = await cdp.evaluate(`
    return await window.forge.handwrite.coachRunAdaptive(
      ${JSON.stringify(id)}, '', ${JSON.stringify(STALE_DRIVER)})
  `)
  check('冷却期内不再自动重出（adapted:false）', second?.adapted === false, JSON.stringify(second?.adapted))
  check('冷却说明可辨认', /一分钟|冷却|自动重出过一次/.test(String(second?.adaptNote ?? '')), String(second?.adaptNote))

  // 还原端点/路由/降级设置
  await cdp.evaluate(`
    await window.forge.settings.set('endpoints', ${JSON.stringify(originalEndpoints)})
    await window.forge.settings.set('routing', ${JSON.stringify(originalRouting ?? {})})
    await window.forge.settings.set('fallback', ${JSON.stringify(originalFallback ?? { enabled: true, order: [] })})
    return true
  `)
  originalEndpoints = null

  const errs = cdp.errors()
  check('渲染层无未捕获异常', errs.length === 0, JSON.stringify(errs.slice(0, 2)))
} finally {
  if (originalEndpoints) {
    try {
      await cdp.evaluate(`
        await window.forge.settings.set('endpoints', ${JSON.stringify(originalEndpoints)})
        await window.forge.settings.set('routing', ${JSON.stringify(originalRouting ?? {})})
        await window.forge.settings.set('fallback', ${JSON.stringify(originalFallback ?? { enabled: true, order: [] })})
        return true
      `)
    } catch { /* 尽力还原 */ }
  }
  if (id && !hadSession) {
    db.prepare('DELETE FROM handwrite_msg WHERE handwrite_id=?').run(id)
    db.prepare('DELETE FROM handwrite_session WHERE handwrite_id=?').run(id)
    console.log(`  已清理测试题会话：${id}`)
  }
  await cdp.close()
  db.close()
  srv.close()
}

console.log(failed ? `\n✗ ${failed} 项失败` : '\n✓ 全部通过')
process.exit(failed ? 1 : 0)