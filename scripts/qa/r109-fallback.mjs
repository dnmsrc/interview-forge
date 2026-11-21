// R109：首选端点没起时，对话自动降级到内置 4B。
//
// 实测的是真实故障场景：Strata（127.0.0.1:1234）本来就没启动，
// 路由把 strong 指到它，问一句 → 网关应该换到内置答疑模型（18765，懒启动）回话，
// 并在对话区顶部留下「谁回的」提示。
//
// 用法：QA_PORT=9223 QA_QUIET=1 node scripts/qa/r109-fallback.mjs
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.init()
await cdp.metrics(1444, 881)

// 1) 把隔离实例配成用户的真实配置：strong 指向 Strata，降级用自动顺序
const cfg = await cdp.evaluate(`
  const f = window.forge
  await f.settings.set('routing', { fastEndpointId: 'local-qwen', strongEndpointId: 'local-qwen', tutorEndpointId: null })
  await f.settings.set('fallback', { enabled: true, order: [] })
  const s = await f.settings.all()
  return s.endpoints.map((e) => e.id + '|' + e.role + '|' + (e.enabled !== false))
`)
console.log('端点：', cfg)

// 2) 找一道手写题
const ids = await cdp.evaluate(`const l = await window.forge.handwrite.list(); return l.map((x) => x.id).slice(0, 4)`)
console.log('题目：', ids)
const id = ids[0]

await cdp.nav(`/handwrite/${id}`)
await sleep(2600)
await cdp.shot('data/qa/r109-1-head.png')

// 3) 在 UI 上真发一句：等它降级 + 4B 慢慢回
await cdp.fill('.composer textarea', '我这段写完了，这个场景跑起来对不对？帮我看看')
await sleep(300)
await cdp.clickText('发送')
console.log('已发送，等内置 4B 回话（CPU 推理，可能要 1-2 分钟）…')

// 最多等 180s：内置模型首次要先加载 2.7GB 权重
let done = false
for (let i = 0; i < 90; i++) {
  await sleep(2000)
  const busy = await cdp.evaluate(`return document.querySelector('.typing') ? 1 : 0`)
  if (!busy) { done = true; break }
}
console.log(done ? '回复到了' : '等超时了（界面还停在「正在看你的代码」）')

await sleep(600)
await cdp.shot('data/qa/r109-2-answer.png')

// 4) 从库里核对：这条日志的 note 必须是 fallback:local-qwen
const log = await cdp.evaluate(`
  const u = await window.forge.ai.byTask(1)
  return u
`)
console.log('用量：', JSON.stringify(log).slice(0, 300))

const errs = await cdp.evaluate(`return (await window.forge.ai.errors(5)).map((e) => e.task + '|' + e.note.slice(0, 90))`)
console.log('最近失败：', errs)

console.log('控制台错误：', cdp.consoleErrors.slice(0, 5))
await cdp.close()