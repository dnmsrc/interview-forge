// r138-db-open.mjs —— 用户报的「你这个根本打不开呀」是否真的修好
//
// 现场：打开手写代码，工作台整块报
//   Error invoking remote method 'handwrite.coachOpen': Error: 数据库尚未初始化
// 真因是初始化撞锁（database is locked），应用在没有库的状态下起了窗口。
// r137 已从底层证明「busy_timeout 提前 + 撞锁重试」能过；本脚本验证应用层：
//   正常路径能打开手写工作台，且不再出现「数据库尚未初始化」。
import { Cdp, sleep } from './cdp.mjs'

const OUT = 'data/qa'
const ID = process.env.HW_ID || 'fe-browser-render'
const main = await Cdp.connect()
const results = []
const rec = (name, ok, detail) => {
  results.push({ ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  · ' + detail : ''}`)
}

await main.metrics(1456, 877)

// [1] 后端：coachOpen 不再抛「数据库尚未初始化」
const open = await main.evaluate(`
  try {
    const s = await window.forge.handwrite.coachOpen(${JSON.stringify(ID)})
    return { ok: true, hasProfile: !!s?.profile, msgs: s?.msgs?.length ?? 0 }
  } catch (e) { return { ok: false, message: String(e?.message || e) } }
`)
rec('coachOpen 能拿到会话（不是「数据库尚未初始化」）', open.ok && open.hasProfile,
  open.ok ? `${open.msgs} 条消息` : open.message)

// [2] 界面：手写工作台真的渲染出来，而不是「工作台没打开」
await main.nav('/handwrite/' + ID)
await sleep(2200)
const ui = await main.evaluate(`
  const txt = document.body.innerText
  return {
    dbNotInit: /数据库尚未初始化/.test(txt),
    failed: /工作台没打开/.test(txt),
    loading: /加载中/.test(txt),
    hasEditor: !!document.querySelector('.ce-ta'),
    // 工作台打开的标志：有「运行」按钮或场景/输出面板
    hasRun: [...document.querySelectorAll('button')].some(b => /^运行$/.test(b.innerText.trim()))
  }
`)
rec('页面没有「数据库尚未初始化」', !ui.dbNotInit, ui.dbNotInit ? '仍出现' : '')
rec('页面没有「工作台没打开」', !ui.failed, ui.failed ? '仍出现' : '')
rec('编辑器已挂载', ui.hasEditor, ui.hasEditor ? '' : '找不到 .ce-ta')
rec('运行按钮在', ui.hasRun, ui.hasRun ? '' : '找不到「运行」')
await main.shot(`${OUT}/r138-1-handwrite.png`)

// [3] 侧栏不再永久「加载中」
await main.nav('/today')
await sleep(1600)
const side = await main.evaluate(`
  const txt = document.body.innerText
  return { loading: /加载中/.test(txt), broken: /数据库尚未初始化/.test(txt) }
`)
rec('侧栏不再永久「加载中」', !side.loading, side.loading ? '仍有' : '')
await main.shot(`${OUT}/r138-2-today.png`)

// [4] 失败文案可操作：describeDbError 的映射（纯函数，直接问主进程的构建产物不划算，
// 这里只校验正常路径已无该文案；锁场景由 r139 用真实锁验证）
await main.close()
const failed = results.filter(r => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} PASS`)
if (failed.length) process.exit(1)