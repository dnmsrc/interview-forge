#!/usr/bin/env node
/**
 * 「停止生成」的端到端自检（需要已起实例）。
 *
 * 做法：本地起一个不出网的假 OpenAI 端点，它慢慢吐 SSE 增量；让页面按「停止前」的
 * 姿势发起 coachAsk（不 await，把 promise 挂在 window 上），1 秒后调 coachStop，
 * 然后看三件事：
 *   1) coachAsk 以「已停止生成」收场；
 *   2) 聊天记录与状态卡一条都没落（停止等于这一轮不要了）；
 *   3) 停止后再调一次 coachStop 返回 ok:false（controller 已清理，不会卡住下一轮）。
 *
 * 用法：QA_QUIET=1 QA_PORT=9227 node scripts/qa/t-stop-smoke.mjs
 */
import http from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { Cdp, sleep } from './cdp.mjs'

const FAKE_PORT = 18931
const root = join(import.meta.dirname, '..', '..')
const dbPath = join(root, 'data', 'app.db')

let failed = 0
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`)
  if (!ok) failed++
}

// ---------- 不出网的假端点：每 100ms 吐一个增量，共 20 个 ----------
const srv = http.createServer((req, res) => {
  if (!String(req.url ?? '').endsWith('/chat/completions')) { res.writeHead(404).end(); return }
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
  const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`)
  send({ choices: [{ delta: { reasoning_content: '先想一下' } }] })
  let i = 0
  const timer = setInterval(() => {
    i++
    send({ choices: [{ delta: { content: `第${i}段` } }] })
    if (i >= 20) {
      clearInterval(timer)
      send({ choices: [{ delta: {}, finish_reason: 'stop' }] })
      res.write('data: [DONE]\n\n')
      res.end()
    }
  }, 100)
  req.on('close', () => clearInterval(timer))
})
await new Promise((r) => srv.listen(FAKE_PORT, '127.0.0.1', r))

const db = new DatabaseSync(dbPath)
db.exec('PRAGMA busy_timeout=8000')
const cdp = await Cdp.connect()
let originalEndpoints = null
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

  // 临时把假端点塞进设置（一定放进 finally 还原）
  // 端点存的是 'ai.endpoints'（saveEndpoints 的键），settings.set('endpoints', …) 只是写入别名
  originalEndpoints = await cdp.evaluate("return await window.forge.settings.get('ai.endpoints');")
  await cdp.evaluate(`
    const list = (await window.forge.settings.get('ai.endpoints')) ?? []
    const fake = {
      id: 'qa-fake-slow', label: 'QA 慢速假端点', baseUrl: 'http://127.0.0.1:${FAKE_PORT}/v1',
      model: 'qa-fake', role: 'strong', enabled: true, local: true, temperature: 0, maxTokens: 4096
    }
    await window.forge.settings.set('endpoints', [...list, fake])
    return true
  `)

  // 先把会话建出来（coachOpen 会写开场白），下面取到的才是「提问前」的真实基线；
  // 不先建的话 coachAsk 里的 ensureSession 会顺手插开场白，看起来像「停止后落了一条消息」。
  await cdp.evaluate(`return await window.forge.handwrite.coachOpen(${JSON.stringify(id)});`)

  const before = {
    msgs: db.prepare('SELECT COUNT(*) n FROM handwrite_msg WHERE handwrite_id=?').get(id).n,
    state: db.prepare('SELECT state FROM handwrite_session WHERE handwrite_id=?').get(id)?.state ?? null
  }
  // 发起（不 await），让请求先进入流式状态；promise 挂在 window 上，稍后由 stop 打断
  await cdp.evaluate(`
    window.__qaAsk = window.forge.handwrite.coachAsk(${JSON.stringify(id)}, 'QA 停止测试：这条不该落库', '', '', 'qa-fake-slow', 9001)
    window.__qaAsk.then((r) => { window.__qaResolved = { resolved: true, r } }).catch((e) => {
      window.__qaRejected = { message: String(e?.message ?? e), kind: e?.kind, name: e?.name }
    })
    return true
  `)
  await sleep(1200)

  const stop = await cdp.evaluate(`return await window.forge.handwrite.coachStop(${JSON.stringify(id)});`)
  check('生成中 coachStop 返回 ok:true', stop?.ok === true, JSON.stringify(stop))

  // 等 coachAsk 收场（最多 5 秒；abort 应该近即时）
  let rejected = null
  for (let i = 0; i < 25; i++) {
    rejected = await cdp.evaluate('return window.__qaRejected ?? null;')
    if (rejected) break
    await sleep(200)
  }
  const resolved = await cdp.evaluate('return window.__qaResolved ?? null;')
  check('coachAsk 被停止而失败（没有当成成功返回）', resolved === null, JSON.stringify(resolved))
  check('错误文案可辨认「已停止生成」', /已停止生成/.test(String(rejected?.message ?? '')), String(rejected?.message ?? '(未收场)'))
  // IPC 只保证 message 字符串过桥；kind 是自定义属性，Electron 序列化不一定带，记录实测值供渲染层参考
  console.log(`      渲染层收到的错误对象：kind=${JSON.stringify(rejected?.kind)} name=${JSON.stringify(rejected?.name)}`)

  const after = {
    msgs: db.prepare('SELECT COUNT(*) n FROM handwrite_msg WHERE handwrite_id=?').get(id).n,
    state: db.prepare('SELECT state FROM handwrite_session WHERE handwrite_id=?').get(id)?.state ?? null
  }
  check('停止后没有落任何对话消息', after.msgs === before.msgs, `${before.msgs} → ${after.msgs}`)
  check('停止后状态卡没有改动', after.state === before.state, String(after.state))

  const stopAgain = await cdp.evaluate(`return await window.forge.handwrite.coachStop(${JSON.stringify(id)});`)
  check('停止后 controller 已清理（再停返回 ok:false）', stopAgain?.ok === false, JSON.stringify(stopAgain))

  const errs = cdp.errors()
  check('渲染层无未捕获异常', errs.length === 0, JSON.stringify(errs.slice(0, 2)))
} finally {
  // 还原设置与测试题（先还端点，避免假端点留在用户配置里）
  if (originalEndpoints) {
    try {
      await cdp.evaluate(`
        await window.forge.settings.set('endpoints', ${JSON.stringify(originalEndpoints)})
        return true
      `)
    } catch (e) { console.log(`  ! 还原端点失败：${String(e?.message ?? e)}`) }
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