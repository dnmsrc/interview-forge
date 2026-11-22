#!/usr/bin/env node
/**
 * 「停止 / 用时 / 已通过 / 自适应运行」这几个新 IPC 的冒烟自检（需要已起实例）。
 *
 * 不碰模型：停止只在空闲态验（ok:false），自适应只验桥接存在（真跑要花模型调用，
 * 且有 60s 冷却，不适合放进冒烟）。用时/通过状态是真调、真落库，测完按原值恢复；
 * 如果特地挑了一道没打开过的题，直接清掉它这次的会话行。
 *
 * 用法：QA_QUIET=1 QA_PORT=9227 node scripts/qa/t-ipc-smoke.mjs
 */
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { Cdp } from './cdp.mjs'

const root = join(import.meta.dirname, '..', '..')
const dbPath = join(root, 'data', 'app.db')

let failed = 0
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`)
  if (!ok) failed++
}

const db = new DatabaseSync(dbPath)
db.exec('PRAGMA busy_timeout=8000')
const cdp = await Cdp.connect()
try {
  await cdp.waitFor('Boolean(window.forge?.handwrite)', 25000, 'preload 桥接就绪')
  const cards = await cdp.evaluate('return await window.forge.handwrite.list();')
  check('handwrite.list 可用', Array.isArray(cards) && cards.length > 0, `${cards?.length ?? 0} 题`)

  // 优先挑一道还没打开过的题：测完把整行删掉即可，不动用户已有进度
  const existing = new Set(
    db.prepare('SELECT handwrite_id FROM handwrite_session').all().map((r) => String(r.handwrite_id)))
  const fresh = (cards ?? []).map((c) => String(c.id)).find((id) => !existing.has(id))
  const id = fresh ?? String(cards[0].id)
  const hadSession = existing.has(id)
  const baseline = hadSession
    ? db.prepare('SELECT elapsed_ms, passed_at FROM handwrite_session WHERE handwrite_id=?').get(id)
    : { elapsed_ms: 0, passed_at: null }
  console.log(`  测试题：${id}（${hadSession ? '已有会话，测完恢复原值' : '没有会话，测完清理'}）`)

  const bridge = await cdp.evaluate(`
    const h = window.forge.handwrite
    return {
      coachStop: typeof h.coachStop,
      coachElapsed: typeof h.coachElapsed,
      coachPassed: typeof h.coachPassed,
      coachRunAdaptive: typeof h.coachRunAdaptive
    }
  `)
  for (const [k, v] of Object.entries(bridge ?? {})) check(`preload 暴露 ${k}`, v === 'function', String(v))

  const session = await cdp.evaluate(`return await window.forge.handwrite.coachOpen(${JSON.stringify(id)});`)
  check('coachOpen 带 elapsedMs:number', typeof session?.elapsedMs === 'number', String(session?.elapsedMs))
  check('coachOpen 带 passedAt:null|string',
    session?.passedAt === null || typeof session?.passedAt === 'string', String(session?.passedAt))

  // 空闲时停止：幂等返回 ok:false，不抛错
  const idleStop = await cdp.evaluate(`return await window.forge.handwrite.coachStop(${JSON.stringify(id)});`)
  check('空闲状态 coachStop 返回 ok:false', idleStop?.ok === false, JSON.stringify(idleStop))

  // 用时累加与边界
  const base = Number(baseline.elapsed_ms ?? 0)
  const e1 = await cdp.evaluate(`return await window.forge.handwrite.coachElapsed(${JSON.stringify(id)}, 1234);`)
  check('coachElapsed 累加 1234ms', e1?.ok === true && e1.elapsedMs === base + 1234, JSON.stringify(e1))
  const e2 = await cdp.evaluate(`return await window.forge.handwrite.coachElapsed(${JSON.stringify(id)}, -5000);`)
  check('coachElapsed 负数按 0', e2?.elapsedMs === e1?.elapsedMs, String(e2?.elapsedMs))
  const e3 = await cdp.evaluate(`return await window.forge.handwrite.coachElapsed(${JSON.stringify(id)}, 999999999);`)
  check('coachElapsed 单次夹紧到 600000', e3?.elapsedMs === e2?.elapsedMs + 600000, String(e3?.elapsedMs))

  // 「写完过全绿」的时间：第一次写、重复写保持、清空
  const p1 = await cdp.evaluate(`return await window.forge.handwrite.coachPassed(${JSON.stringify(id)}, true);`)
  check('coachPassed(true) 写入时间', typeof p1?.passedAt === 'string', JSON.stringify(p1))
  const p2 = await cdp.evaluate(`return await window.forge.handwrite.coachPassed(${JSON.stringify(id)}, true);`)
  check('coachPassed(true) 重复调用保留第一次时间', p2?.passedAt === p1?.passedAt, String(p2?.passedAt))
  const p3 = await cdp.evaluate(`return await window.forge.handwrite.coachPassed(${JSON.stringify(id)}, false);`)
  check('coachPassed(false) 清空', p3?.passedAt === null, JSON.stringify(p3))

  // 落库侧确认：列真的在写（不是只回内存值）
  const row = db.prepare('SELECT elapsed_ms, passed_at FROM handwrite_session WHERE handwrite_id=?').get(id)
  check('elapsed_ms 已落库', Number(row?.elapsed_ms ?? 0) === e3?.elapsedMs, String(row?.elapsed_ms))
  check('passed_at 清空已落库', (row?.passed_at ?? null) === null, String(row?.passed_at))

  // 恢复基线（用时接口只能加不能减，只能直连库回写）
  db.prepare('UPDATE handwrite_session SET elapsed_ms=?, passed_at=? WHERE handwrite_id=?')
    .run(Number(baseline.elapsed_ms ?? 0), baseline.passed_at ?? null, id)
  if (!hadSession) {
    db.prepare('DELETE FROM handwrite_msg WHERE handwrite_id=?').run(id)
    db.prepare('DELETE FROM handwrite_session WHERE handwrite_id=?').run(id)
  }
  check('测试题状态已恢复/清理', true)

  const errs = cdp.errors()
  check('渲染层无未捕获异常', errs.length === 0, JSON.stringify(errs.slice(0, 2)))
} finally {
  await cdp.close()
  db.close()
}

console.log(failed ? `\n✗ ${failed} 项失败` : '\n✓ 全部通过')
process.exit(failed ? 1 : 0)