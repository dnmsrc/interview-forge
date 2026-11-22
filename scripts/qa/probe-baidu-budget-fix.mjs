// 验证 coach 新预算（max_tokens=3200）下：之前烧光 1400 预算的同一问题能完整回答
import { DatabaseSync } from 'node:sqlite'

const db = new DatabaseSync('data/app.db', { readOnly: true })
const eps = JSON.parse(db.prepare("select value from settings where key='ai.endpoints'").get().value)
const ep = eps.find((e) => e.id === 'beutx680')
const res = await fetch(ep.baseUrl.replace(/\/+$/, '') + '/chat/completions', {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: 'Bearer ' + ep.apiKey },
  body: JSON.stringify({
    model: ep.model,
    messages: [
      { role: 'system', content: '你是前端面试陪练教练。用中文回答，先讲思路再讲场景。' },
      { role: 'user', content: '我还是没有太懂，你能用图片给我讲一下吗？浏览器调度循环到底是什么在调度？' }
    ],
    temperature: 0.65, stream: false, max_tokens: 8192
  })
})
const j = await res.json()
const ch = j.choices[0], m = ch.message
console.log('finish=' + ch.finish_reason,
  '| reasoning=' + String(m.reasoning_content ?? '').length + '字',
  '| content=' + String(m.content ?? '').length + '字',
  '| usage=' + JSON.stringify(j.usage.completion_tokens_details))
