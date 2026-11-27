import fs from 'node:fs'

const WRITE = process.argv.includes('--write')

// nodes：单行内联数组，整段唯一文本替换
const textSubs = [
  ['content/nodes/ai/eval.json', '"related": ["ai.serving.infer-serving.cost-latency", "eng.release"]', '"related": ["ai.serving.infer-serving.cost-latency", "cs.devops.iac.release-strategy"]'],
  ['content/nodes/ai/eval.json', '"related": ["ai.harness.agent-loop.compaction-recovery", "ai.framework"]', '"related": ["ai.harness.agent-loop.compaction-recovery", "ai.prompt.core.patterns"]'],
  ['content/nodes/ai/eval.json', '"related": ["ai.harness.agent-loop.compaction-recovery", "ai.reliability"]', '"related": ["ai.harness.agent-loop.compaction-recovery", "be.mq.reliability.idempotent"]'],
  ['content/nodes/ai/harness.json', '"prerequisites": ["ai.harness.agent-loop", "ai.context"]', '"prerequisites": ["ai.harness.agent-loop"]'],
  ['content/nodes/ai/rag.json', '"related": ["ai.rag.retrieval-pipeline.hybrid-retrieval", "ai.context"]', '"related": ["ai.rag.retrieval-pipeline.hybrid-retrieval", "ai.harness.agent-loop.context-budget"]'],
  ['content/nodes/ai/tools.json', '"related": ["ai.tools.tool-calling.tool-design-routing", "ai.reliability"]', '"related": ["ai.tools.tool-calling.tool-design-routing", "ai.prompt.core.injection"]'],
  ['content/questions/ai/memory/memory-skill.json', '"related": ["ai.eval.evaluation-qa.online-regression", "ai.reliability", "cs.design"]', '"related": ["ai.eval.evaluation-qa.online-regression", "ai.memory.memory-skill.long-term-memory", "cs.design"]']
]

// questions：同一 id 多次出现且语义不同，按行号（1 基，已由 grep 核对）逐个给目标
const lineSubs = {
  'content/questions/ai/eval/evaluation-qa.json': [
    [411, 'cs.devops.iac.release-strategy'],
    [488, 'cs.devops.iac.release-strategy']
  ],
  'content/questions/ai/harness/agent-loop.json': [[551, 'ai.harness.agent-loop.compaction-recovery']],
  'content/questions/ai/rag/retrieval-pipeline.json': [
    [50, 'ai.harness.agent-loop.context-budget'],
    [295, 'ai.harness.agent-loop.context-budget'],
    [572, 'ai.harness.agent-loop.context-budget'],
    [883, 'ai.harness.agent-loop.context-budget']
  ],
  'content/questions/ai/serving/infer-serving.json': [[258, 'ai.serving.infer-serving.cost-latency']],
  'content/questions/ai/tools/tool-calling.json': [
    [272, 'ai.prompt.core.injection'],
    [553, 'ai.tools.tool-calling.tool-design-routing'],
    [624, 'ai.tools.tool-calling.tool-design-routing'],
    [699, 'ai.prompt.core.injection']
  ]
}

const obsolete = new Set(['ai.context', 'ai.framework', 'ai.reliability', 'eng.incident', 'eng.perf', 'eng.consist', 'eng.release'])
let fails = 0

// 1) nodes 文本替换
const dirtyFiles = new Map()
for (const [file, from, to] of textSubs) {
  const cur = dirtyFiles.get(file) ?? fs.readFileSync(file, 'utf8')
  const n = cur.split(from).length - 1
  if (n !== 1) {
    console.log(`❌ ${file} 期望命中 1 次，实际 ${n}：${from.slice(0, 70)}`)
    fails++
    continue
  }
  dirtyFiles.set(file, cur.replace(from, to))
  console.log(`✅ ${file}  ${from.match(/"([^"]+)"\]$/)?.[1]} → ${to.match(/"([^"]+)"\]$/)?.[1]}`)
}

// 2) questions 按行替换
for (const [file, ops] of Object.entries(lineSubs)) {
  const lines = fs.readFileSync(file, 'utf8').split('\n')
  const sorted = [...ops].sort((a, b) => b[0] - a[0])
  for (const [lineNo, target] of sorted) {
    const raw = lines[lineNo - 1]
    if (raw === undefined) {
      console.log(`❌ ${file}:${lineNo} 行不存在`)
      fails++
      continue
    }
    const m = raw.match(/^(\s*)("[^"]+")(,?)$/)
    if (!m || !obsolete.has(m[2].slice(1, -1))) {
      console.log(`❌ ${file}:${lineNo} 不是可替换的废弃 id 行：${JSON.stringify(raw)}`)
      fails++
      continue
    }
    lines[lineNo - 1] = `${m[1]}"${target}"${m[3]}`
    console.log(`✅ ${file}:${lineNo}  ${m[2]} → "${target}"`)
  }
  dirtyFiles.set(file, lines.join('\n'))
}

if (fails) {
  console.log(`\n中止：${fails} 处未通过校验，未写入任何文件`)
  process.exit(1)
}

for (const [file, content] of dirtyFiles) {
  if (!WRITE) continue
  JSON.parse(content)
  fs.writeFileSync(file, content)
}

console.log(`\n${WRITE ? '已写入' : 'dry-run 通过（未写入）'}：${dirtyFiles.size} 个文件`)