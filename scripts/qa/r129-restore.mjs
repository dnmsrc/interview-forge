// 把 r129-prep 误删的 fe-browser-events 代码与对话，从 SQLite 残留页里重建回来。
// 数据来源：freelist 页里仍保留的原样 TEXT 字节（我用 r129-msgs.mjs / page 扫描确认过）。
// 原则：正文（text）尽力还原；场景脚本与运行结果只在能严格校验时保留，宁可空着也不写错。
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

const HID = 'fe-browser-events'
const data = readFileSync('data/app.db')
let ps = data.readUInt16BE(16)
if (ps === 1) ps = 65536

const printable = (b) => b >= 0x20 || b === 0x09 || b === 0x0a || b === 0x0d
function extract(pos, fwd) {
  let e = pos
  while (e < data.length && e - pos < fwd && printable(data[e])) e++
  return data.subarray(pos, e).toString('utf8')
}

/* ---------- 1. session 行：code / driver / state / updated_at ---------- */
const sessStart = 420 * ps
const page = data.subarray(sessStart, sessStart + ps)
const segs = []
let cur = 0
for (let i = 0; i < page.length; i++) {
  if (!printable(page[i])) { if (i - cur > 8) segs.push([cur, i]); cur = i + 1 }
}
if (page.length - cur > 8) segs.push([cur, page.length])

const sessSeg = segs.map(([a, b]) => page.subarray(a, b).toString('utf8'))
  .find((t) => t.startsWith(HID + 'class BrowserLoop'))
if (!sessSeg) throw new Error('没找到 session 残留段')

// session 列序：handwrite_id, code, driver, state, elapsed_ms, passed_at, updated_at
const afterId = sessSeg.slice(HID.length)
const driverAt = afterId.indexOf("check('只传 name 不传 fn'")
if (driverAt < 0) throw new Error('没找到 driver 起点')
const codeRaw = afterId.slice(0, driverAt)
/**
 * 残留页里是 11-22 10:10 那一版，里面有一处手误 `macro.fn && acro.fn()`。
 * 用户后来自己改对了（23:16 的界面截图第 28 行是 `macro.fn && macro.fn()`），
 * 所以恢复成他最后改对的样子，别把已经修掉的笔误又塞回去。
 */
const code = codeRaw.replace(/acro\.fn\(\);/g, 'macro.fn();')
const rest = afterId.slice(driverAt)
const stateAt = rest.lastIndexOf('{"tried"')
if (stateAt < 0) throw new Error('没找到 state')
const driver = rest.slice(0, stateAt)
const stateJson = rest.slice(stateAt)
const tail = /\{"tried"[\s\S]*?\}(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})/.exec(stateJson)
if (!tail) throw new Error('state 后面没接 updated_at')
const state = tail[0].slice(0, tail[0].length - tail[1].length)
const updatedAt = tail[1]
console.log('session 恢复：code', code.length, 'driver', driver.length, 'updated_at', updatedAt)

/* ---------- 2. 对话消息 ---------- */
const rows = []
for (const role of ['user', 'coach']) {
  const kb = Buffer.from(HID + role)
  let at = 0
  while (true) {
    const i = data.indexOf(kb, at)
    if (i < 0) break
    at = i + 1
    const t = extract(i + kb.length, 8000)
    const m = /(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})/.exec(t)
    if (!m) continue
    rows.push({ role, at: m[1], body: t.slice(0, m.index), page: Math.floor(i / ps), pos: i })
  }
}

// 括号配平地切出 run JSON
function cutJson(s, start) {
  let depth = 0
  let inStr = false
  let esc = false
  for (let i = start; i < s.length; i++) {
    const c = s[i]
    if (inStr) {
      if (esc) esc = false
      else if (c === '\\') esc = true
      else if (c === '"') inStr = false
      continue
    }
    if (c === '"') { inStr = true; continue }
    if (c === '{') depth++
    else if (c === '}') { depth--; if (depth === 0) return s.slice(start, i + 1) }
  }
  return null
}

const parsed = []
for (const r of rows) {
  // 他真实的记录都在 08:12~10:10 这一段；之后的（23:54）是我这次跑测试写进去的，不能当历史
  if (r.at > '2026-11-22 12:00') continue
  const body = r.body
  let text = body
  let scenario = null
  let run = null
  let reasoning = null

  const runAt = body.indexOf('{"driver":')
  if (runAt >= 0) {
    const json = cutJson(body, runAt)
    if (json) {
      try {
        const o = JSON.parse(json)
        if (o && typeof o.driver === 'string' && Array.isArray(o.cases)) run = json
      } catch { /* 截断/损坏就丢掉，不能给界面塞一个假的运行结果 */ }
      if (run) {
        text = body.slice(0, runAt)
        reasoning = body.slice(runAt + json.length) || null
      }
    }
  }

  // text 末尾如果挂着一段完整的 check(...)，那是这轮的场景脚本（模型输出里被切出来的）
  const scAt = text.lastIndexOf("check('")
  if (scAt > 0) {
    const tailStr = text.slice(scAt).trimEnd()
    // 判据：以 check( 开头、以 }) 收尾、长度像一段脚本。
    // 不用「有没有中文」判断——场景里的断言名本身就是中文，那样会把真场景全漏掉。
    if (/^check\('/.test(tailStr) && /\}\)\s*$/.test(tailStr) && tailStr.length < 2500) {
      scenario = tailStr
      text = text.slice(0, scAt)
    }
  }

  text = text.replace(/^[^\u4e00-\u9fff\w"'(]+/, '').trimEnd()
  if (!text.trim()) continue
  // 同一句话在多个残留页里重复出现：按正文前 60 字去重
  parsed.push({ role: r.role, at: r.at, text, scenario, run, reasoning })
}

const uniq = []
const seen = new Set()
for (const m of parsed) {
  const key = m.role + '|' + m.at + '|' + m.text.slice(0, 60)
  if (seen.has(key)) continue
  seen.add(key)
  uniq.push(m)
}
// 同一秒内：先问后答
uniq.sort((a, b) => (a.at === b.at ? (a.role === b.role ? 0 : a.role === 'user' ? -1 : 1) : a.at.localeCompare(b.at)))

/**
 * 开场白是会话创建时由 ensureSession 插的固定文案，残留页里那一份被后来的测试数据覆盖了。
 * 文案固定，补回来；时间取他第一条发言之前——不编内容，只补回程序本来就会写的那一句。
 */
const OPENING = '代码写在这儿，写完按 Ctrl+Enter 跑场景验证。\n\n想让我按你现在的代码出一场景，就说「跑个场景」；卡在哪、哪儿报错，直接问。'
if (uniq.length && !uniq[0].text.startsWith('代码写在这儿')) {
  uniq.unshift({ role: 'coach', at: '2026-11-22 08:12:00', text: OPENING, scenario: null, run: null, reasoning: null })
}

console.log('消息恢复：', uniq.length, '条（user', uniq.filter((m) => m.role === 'user').length, '/ coach', uniq.filter((m) => m.role === 'coach').length, '）')
writeFileSync('data/qa/r129-restored.json', JSON.stringify({ code, driver, state, updatedAt, msgs: uniq }, null, 2), 'utf8')

/* ---------- 3. 写回数据库 ---------- */
if (process.argv.includes('--write')) {
  if (existsSync('data/app.db-wal')) { /* 实例已停，直接写 */ }
  const db = new DatabaseSync('data/app.db')
  db.prepare('DELETE FROM handwrite_msg WHERE handwrite_id=?').run(HID)
  db.prepare('DELETE FROM handwrite_session WHERE handwrite_id=?').run(HID)
  db.prepare(
    `INSERT INTO handwrite_session(handwrite_id, code, driver, state, elapsed_ms, passed_at, updated_at)
     VALUES(?,?,?,?,?,?,?)`
  ).run(HID, code, driver, state, 0, null, updatedAt)
  const ins = db.prepare(
    `INSERT INTO handwrite_msg(handwrite_id, role, text, scenario, run, reasoning, created_at)
     VALUES(?,?,?,?,?,?,?)`
  )
  for (const m of uniq) ins.run(HID, m.role, m.text, m.scenario, m.run, m.reasoning, m.at)
  const n = db.prepare('SELECT COUNT(*) c FROM handwrite_msg WHERE handwrite_id=?').get(HID).c
  console.log('已写回，库里消息数 =', n)
  db.close()
} else {
  console.log('（dry-run：加 --write 才写回）')
}