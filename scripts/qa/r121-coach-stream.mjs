import { Cdp, sleep } from './cdp.mjs'
import http from 'node:http'
const PORT = 9778
let hits = []
const server = http.createServer((req, res) => {
  if (!req.url.includes('/chat/completions')) { res.writeHead(404); res.end(); return }
  hits.push(Date.now())
  console.log('[fake] hit', new Date().toISOString())
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const thinkSegs = ['This question is about the event loop.', 'He has not written any code yet.', 'Give a macrotask scenario first.', 'Let him predict the output order.']
  const svg = '<svg viewBox="0 0 520 120" xmlns="http://www.w3.org/2000/svg"><rect x="10" y="20" width="120" height="40" rx="6" fill="none" stroke="#8ab4ff"/><text x="70" y="45" fill="#8ab4ff" font-size="13" text-anchor="middle">宏任务</text><rect x="200" y="20" width="120" height="40" rx="6" fill="none" stroke="#8ab4ff"/><text x="260" y="45" fill="#8ab4ff" font-size="13" text-anchor="middle">微任务</text><line x1="130" y1="40" x2="196" y2="40" stroke="#8ab4ff"/></svg>'
  const textSegs = [
    '先**别写代码**。我给你一个场景，你猜猜输出：\n\n队列里排了三件事，先冲进来的小事情要全部干完才算一轮。\n\n看图：\n\n',
    '```svg\n' + svg + '\n```\n\n',
    '给你一段只打日志的场景，跑完把 `输出顺序` 填进来：\n\n想想哪一行最先打出来。'
  ]
  let i = 0
  const timer = setInterval(() => {
    const data = (kind, content) => JSON.stringify({ choices: [{ delta: { [kind]: content } }] })
    if (i < thinkSegs.length) res.write(`data: ${data('reasoning_content', thinkSegs[i])}\n\n`)
    else if (i < thinkSegs.length + textSegs.length) res.write(`data: ${data('content', textSegs[i - thinkSegs.length])}\n\n`)
    else { res.write('data: [DONE]\n\n'); clearInterval(timer); res.end(); return }
    i++
  }, 900)
})
await new Promise((r) => server.listen(PORT, r))
const t0 = Date.now()
const at = () => `+${((Date.now() - t0) / 1000).toFixed(1)}s`

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)
try {
  await cdp.nav('/')
  await sleep(1600)
  const cfg = { id: 'fake-stream', label: '假流式端点', baseUrl: `http://127.0.0.1:${PORT}/v1`, model: 'fake', role: 'strong', enabled: true, temperature: 0.5 }
  const cfgJson = JSON.stringify(cfg)
  await cdp.evaluate(`
    await window.forge.ai.saveEndpoints([{ id:'tutor', label:'内置答疑', baseUrl:'http://127.0.0.1:1/v1', model:'t', role:'tutor', enabled:false, local:true }, ${cfgJson}]);
    await window.forge.settings.set('routing', { strongEndpointId: 'fake-stream', fastEndpointId: null, tutorEndpointId: null });
    return 'ok';
  `)
  const list = await cdp.evaluate('return await window.forge.handwrite.list();')
  const first = list?.[0]?.id
  await cdp.evaluate(`await window.forge.handwrite.coachReset(${JSON.stringify(first)}); return 1;`)
  await cdp.nav(`/handwrite/${first}`)
  await sleep(2400)
  const before = await cdp.evaluate('return document.querySelectorAll(".msg").length;')
  console.log(at(), '发送前消息数:', before)
  await cdp.fill('.composer textarea', '什么叫浏览器调度的循环？讲讲结构，最好画个图')
  await cdp.evaluate(`document.querySelector('.composer textarea').focus(); return 1;`)
  await cdp.clickSel('.composer button.btn')
  console.log(at(), '已点击发送')
  await sleep(1000)
  await cdp.shot('data/qa/r121-1-streaming-think.png')
  console.log(at(), 'shot1')
  await sleep(1500)
  await cdp.shot('data/qa/r121-2-streaming-text.png')
  console.log(at(), 'shot2')
  await sleep(3500)
  await cdp.shot('data/qa/r121-3-final.png')
  const probe = await cdp.evaluate(`
    return {
      msgs: document.querySelectorAll('.msg').length,
      think: [...document.querySelectorAll('.think')].map(d => ({ open: d.open, len: (d.querySelector('.think-body')?.textContent ?? '').length })),
      svgImg: document.querySelectorAll('.md-body img.coach-svg').length,
      bold: !!document.querySelector('.md-body strong'),
      inlineCode: document.querySelectorAll('.md-body code').length,
      caret: document.querySelectorAll('.caret').length,
      lastText: [...document.querySelectorAll('.msg')].pop()?.textContent?.slice(0, 60) ?? ''
    };
  `)
  console.log(at(), '页面探测:', JSON.stringify(probe, null, 2))
  console.log(at(), '假端点命中:', hits.length, '时间差:', hits.length > 1 ? hits[1] - hits[0] : '-')
  console.log('PASS')
} catch (e) {
  console.error('FAIL:', e?.message ?? e)
  await cdp.shot('data/qa/r121-fail.png').catch(() => {})
  process.exitCode = 1
} finally {
  server.close()
  await cdp.close()
}
