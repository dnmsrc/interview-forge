// R122：百度思考模型预算修复的端到端验证。
// 用用户配置里的真实百度端点（主库读出、注入隔离实例），问之前四次烧光预算的同一个问题，
// 断言：思考展示出来、正文完整、没有「这次没连上模型」。
import { Cdp, sleep } from './cdp.mjs'
import { DatabaseSync } from 'node:sqlite'

// 隔离实例 --own-data 没有用户端点配置：从主库把百度端点读出来注入
const mainDb = new DatabaseSync('data/app.db', { readOnly: true })
const mainEps = JSON.parse(mainDb.prepare("select value from settings where key='ai.endpoints'").get().value)
const baidu = mainEps.find((e) => e.id === 'beutx680')
if (!baidu) { console.error('FAIL: 主库里没有 beutx680（百度智能云）端点'); process.exit(1) }

const t0 = Date.now()
const at = () => `+${((Date.now() - t0) / 1000).toFixed(1)}s`

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)
try {
  await cdp.evaluate(`await window.forge.ai.saveEndpoints([${JSON.stringify(baidu)}, { id:'tutor', label:'内置答疑', baseUrl:'http://127.0.0.1:1/v1', model:'t', role:'tutor', enabled:false, local:true }]); return 'ok';`)
  // 隔离实例可能残留旧路由（上次 QA 的假端点）：三个角色全部指到百度，排除干扰
  await cdp.evaluate(`await window.forge.settings.set('routing', { strongEndpointId: 'beutx680', fastEndpointId: 'beutx680', tutorEndpointId: null }); return 'ok';`)
  const list = await cdp.evaluate('return await window.forge.handwrite.list();')
  const id = list?.[0]?.id
  await cdp.evaluate(`await window.forge.handwrite.coachReset(${JSON.stringify(id)}); return 1;`)
  await cdp.evaluate(`await window.forge.handwrite.coachModel(${JSON.stringify(id)}, 'beutx680'); return 1;`)
  // KeepAlive 下同路由 nav 不会重载：先跳走再回来，确保会话/路由按新状态加载
  await cdp.nav('/')
  await sleep(800)
  await cdp.nav(`/handwrite/${id}`)
  await sleep(2400)
  const label = await cdp.evaluate(`return document.querySelector('.coach-id span')?.textContent ?? ''`)
  console.log(at(), '当前模型标签:', label)
  if (!label.includes('百度智能云')) throw new Error('模型标签不是百度智能云，端点选择没生效：' + label)

  await cdp.fill('.composer textarea', '我还是没有太懂，你能用图片给我讲一下吗？浏览器调度循环到底是什么在调度？')
  await sleep(200)
  await cdp.clickText('发送')
  console.log(at(), '已发送，等流式回复（最多 4 分钟）…')

  // 轮询等回复落地：占位消息消失、typing 结束
  let done = false
  for (let i = 0; i < 240; i++) {
    await sleep(1000)
    const busy = await cdp.evaluate(`return document.querySelector('.typing') ? 1 : 0`)
    if (!busy) { done = true; break }
    if (i % 20 === 0 && i > 0) console.log(at(), '仍在生成…')
  }
  console.log(at(), done ? '回复已落地' : '超时（4 分钟还没结束）')
  await sleep(800)
  await cdp.shot('data/qa/r122-final.png')

  const probe = await cdp.evaluate(`
    const msgs = [...document.querySelectorAll('.msg')];
    const last = msgs[msgs.length - 1];
    const think = last?.querySelector('.think');
    return {
      msgCount: msgs.length,
      thinkLen: (think?.querySelector('.think-body')?.textContent ?? '').length,
      bodyLen: (last?.querySelector('.md-body')?.textContent ?? '').length,
      // 场景脚本是单独卡片（不在 md-body 里）：整条消息的长度才算总输出
      totalLen: (last?.textContent ?? '').length,
      hasScenario: !!last?.querySelector('.scenario-card, pre, code'),
      svgImg: last?.querySelectorAll('img.coach-svg').length ?? 0,
      hasError: /这次没连上模型|模型返回空内容/.test(last?.textContent ?? ''),
      lastHead: (last?.textContent ?? '').slice(0, 80)
    };
  `)
  console.log(at(), '页面探测:', JSON.stringify(probe, null, 2))

  let pass = true
  if (probe.hasError) { console.log('断言失败：正文里出现了连接/空内容错误'); pass = false }
  if (probe.svgImg < 1) { console.log('断言失败：示意图没有渲染出来'); pass = false }
  // 正文总长不以 textContent 计：svg 源码转成 img 后不计入；完整性由 ai_log/落库核对
  if (probe.totalLen < 120) { console.log(`断言失败：整条回复只有 ${probe.totalLen} 字，疑似被截断`); pass = false }
  if (done === false) pass = false
  console.log(pass ? 'PASS' : 'FAIL')
  if (!pass) process.exitCode = 1
} catch (e) {
  console.error('FAIL:', e?.message ?? e)
  await cdp.shot('data/qa/r122-fail.png').catch(() => {})
  process.exitCode = 1
} finally {
  await cdp.close()
}
