// 复现「思考流出来了、正文为空」：观测百度端点 SSE 块的字段与 finish_reason
import { DatabaseSync } from 'node:sqlite'

const db = new DatabaseSync('data/app.db', { readOnly: true })
const eps = JSON.parse(db.prepare("select value from settings where key='ai.endpoints'").get().value)
const ep = eps.find((e) => e.id === 'beutx680')

const system = '你是前端面试陪练教练。用中文回答，先讲思路再讲场景。'
const user = '我还是没有太懂，你能用图片给我讲一下吗？浏览器调度循环到底是什么在调度？'

const res = await fetch(`${ep.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: `Bearer ${ep.apiKey}` },
  body: JSON.stringify({
    model: ep.model,
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    temperature: 0.65,
    stream: true,
    max_tokens: 1400
  })
})
console.log('HTTP', res.status)
if (!res.ok) { console.log((await res.text()).slice(0, 500)); process.exit(1) }

let reasoning = 0, text = 0, finish = null, usage = null, chunkCount = 0, lastContentChunk = null
const deltaKeyHist = new Map()
let buf = ''
for await (const chunk of res.body) {
  buf += new TextDecoder().decode(chunk, { stream: true })
  const lines = buf.split('\n')
  buf = lines.pop() ?? ''
  for (const line of lines) {
    const s = line.trim()
    if (!s.startsWith('data:')) continue
    const payload = s.slice(5).trim()
    if (payload === '[DONE]') { console.log('[DONE]'); continue }
    let j
    try { j = JSON.parse(payload) } catch { console.log('非JSON行:', payload.slice(0, 120)); continue }
    chunkCount++
    const ch = j.choices?.[0] ?? {}
    const d = ch.delta ?? {}
    for (const k of Object.keys(d)) deltaKeyHist.set(k, (deltaKeyHist.get(k) ?? 0) + 1)
    const r = String(d.reasoning_content ?? d.reasoning ?? '')
    const t = String(d.content ?? '')
    if (r) reasoning += r.length
    if (t) { text += t.length; lastContentChunk = { keys: Object.keys(d), finish: ch.finish_reason, sample: t.slice(0, 60) } }
    if (ch.finish_reason) { finish = ch.finish_reason; console.log(`finish_reason=${ch.finish_reason} @chunk${chunkCount} reasoning=${reasoning} text=${text}`) }
    if (j.usage) usage = j.usage
    if (chunkCount <= 5 || chunkCount % 60 === 0) console.log(`chunk${chunkCount}: deltaKeys=[${Object.keys(d).join(',')}] r=${r.length} t=${t.length} fr=${ch.finish_reason ?? ''}`)
  }
}
console.log('---汇总---')
console.log('chunks:', chunkCount, '| reasoning字符:', reasoning, '| content字符:', text, '| finish_reason:', finish)
console.log('delta字段统计:', JSON.stringify([...deltaKeyHist]))
console.log('usage:', JSON.stringify(usage))
console.log('最后一个content块:', JSON.stringify(lastContentChunk))
