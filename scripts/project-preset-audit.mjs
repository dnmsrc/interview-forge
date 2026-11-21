/**
 * 「预置代码 / 泄题」审计：扫全部项目关卡的 skeleton 与讲解区，列出不达标项。
 *
 * 为什么单独成脚本：这套判据要反复跑——改内容前后各跑一次，才知道是「真改掉了」还是「换个说法挪走了」。
 * 判据分两档：
 *   硬信号（能直接判定的）：skeleton 里出现可执行语句、注释里出现步骤配方
 *   软信号（需要人看一眼的）：讲解区（prereq / think / hint）里出现与答案高度重合的代码行
 *
 * 用法：
 *   node scripts/project-preset-audit.mjs                # 全部项目，控制台汇总
 *   node scripts/project-preset-audit.mjs --only=mini-vue-reactivity
 *   node scripts/project-preset-audit.mjs --json         # 只输出 JSON（给整改 worker 用）
 */
import { readdirSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..')
const srcDir = join(root, 'content', 'projects')
const outDir = join(root, 'data', 'qa')

const args = process.argv.slice(2)
const only = args.find((a) => a.startsWith('--only='))?.slice('--only='.length) ?? null
const jsonOnly = args.includes('--json')

/** 去掉块注释与行注释。字符串里的 // 会被误伤，对审计工具可接受。 */
function stripComments(code) {
  return String(code)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1')
}

/**
 * skeleton 的「纯净度」：去掉注释、空行和一个空壳声明之后，不该剩下任何东西。
 * 剩下的每一行都是作者替用户写好的实现——这就是要清单上的一条。
 */
const EMPTY_DECLS = [
  /function\s+[\w$]+\s*\([^()]*\)\s*\{\s*\}/g,          // function f() {}
  /class\s+[\w$]+\s*\{\s*\}/g,                           // class A {}
  /(?:const|let|var)\s+[\w$]+\s*=\s*(?:\([^()]*\)|[\w$]+)\s*=>\s*\{\s*\}/g // const f = () => {}
]

function bareResidual(skeleton) {
  let s = stripComments(skeleton)
  let prev
  do {
    prev = s
    for (const re of EMPTY_DECLS) s = s.replace(re, '\n')
  } while (s !== prev)
  return s
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && l !== '}')
}

/**
 * 把剩下的行分成两档——这是「要不要立刻改」的分界线。
 *
 * light：只有空返回占位（return null / [] / false / 0 / {}），它不携带任何算法信息，
 *        只声明「这个函数会返回什么类型」。留着可以让骨架语法合法、返回类型明确，不算泄题。
 * heavy：对象字面量、new X()、方法调用、赋值、条件分支——这些把设计选择告诉了用户，
 *        正是「你不用想」的部分。清单里要一项一项点名的就是它。
 */
const LIGHT_RETURN = /^return\s*(null|undefined|false|true|0|\[\]|\{\}|''|""|``)\s*;?$/
function gradeResidual(lines) {
  const heavy = []
  const light = []
  for (const l of lines) {
    if (LIGHT_RETURN.test(l)) light.push(l)
    else heavy.push(l)
  }
  return { heavy, light }
}

/** 注释里的「步骤配方」：把答案翻译成中文，比直接给代码更省脑子 */
function recipeSignals(skeleton) {
  const out = []
  const raw = String(skeleton)
  if (/TODO\s*\d*/.test(raw)) out.push('TODO 配方')
  if (/第\s*\d+\s*步[：:]/.test(raw)) out.push('「第 N 步：」配方')
  if (/^\s*\d+[）)]\s/m.test(raw)) out.push('编号步骤列表')
  return out
}

/** 从答案里抽「关键行」：只留足够独特、能用来比对泄漏的行 */
function keyLines(code) {
  return String(code ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length >= 18)
    .filter((l) => /new\s|\.add\(|\.set\(|=|return\s/.test(l))
    .filter((l) => !/^\/[/*]/.test(l))
}

/** 讲解区（prereq / thinking / stage.think / stage.hint / api.example）里是否出现答案的关键行 */
function leakSignals(level) {
  const strong = []
  const weak = []
  const answerLines = new Set()
  for (const st of level.stages ?? []) for (const l of keyLines(st.code)) answerLines.add(l)
  for (const l of keyLines(level.finalCode)) answerLines.add(l)

  const scan = (where, text) => {
    const t = String(text ?? '')
    // 强弱分界：整行原样出现 = 答案被抄进讲解（强）；只是「有三个以上实现行」= 通用知识示例也可能
    //（讲 JSON.parse 怎么用并不泄题），所以只计数、不点名，留给人工巡检。
    for (const l of answerLines) if (t.includes(l)) strong.push({ where, line: l })
    const blocks = [...t.matchAll(/```(?:js|javascript)?\n([\s\S]*?)```/g)].map((m) => m[1])
    let implLines = 0
    for (const b of blocks) implLines += bareResidual(b).length
    if (implLines >= 3) weak.push({ where, lines: implLines })
  }

  for (const p of level.prereq ?? []) scan('prereq', p.md)
  for (const t of level.thinking ?? []) scan('thinking', t.md)
  for (const h of level.hints ?? []) scan('hints', typeof h === 'string' ? h : h?.md ?? h?.text ?? '')
  for (const a of level.api ?? []) scan('api.example', a.args + '\n' + a.returns + '\n' + a.example)
  for (const st of level.stages ?? []) {
    scan(`${st.n}.think`, st.think)
    scan(`${st.n}.hint`, st.hint)
    for (const v of st.vocab ?? []) scan(`${st.n}.vocab`, v.md)
  }
  const seen = new Set()
  const uniqStrong = strong.filter((h) => {
    const k = h.where + '|' + h.line
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
  return { strong: uniqStrong, weak }
}

/** 顶层声明出的名字（let / const / var / function / class） */
const DECL_LINE = /^[ \t]*(?:let|const|var|function|class)\s+([A-Za-z_$][\w$]*)/gm

/** runLevel 注入 vm context 的断言函数：测试里满屏都是，不是用户该建的变量 */
const ASSERT_HELPERS = new Set(['check', 'ok', 'same', 'notSame', 'throws', 'console', 'log', 'warn', 'error', 'info', 'debug', 'table', 'dir'])
function topNames(code) {
  const s = new Set()
  for (const m of String(code ?? '').matchAll(DECL_LINE)) s.add(m[1])
  return s
}

/**
 * S9：测试直接读写了「本关要你自己写的东西」，但题面没交代它是什么、叫什么、为什么要有。
 *
 * 为什么单独成一条：判分是行为测试，测试与用户代码共享同一个 vm context
 *（project-core.mjs 里 code 与 tests 都进同一个 ctx），所以测试可以 `activeEffect = fnA` 直接驱动、
 * `same(activeEffect, null)` 直接读。用户把这个变量改名成 `active`（完全合法的写法），
 * 测试就找不到它 —— 实测 mini-vue lv2 六条里挂五条，而且报错指向 targetMap
 *（「depsMap 没建起来」），把用户引到完全无关的地方查一晚上。
 *
 * 判据分三档：
 *   硬  —— 测试碰了某名字，它既不在 api 契约里、也不在 skeleton 里：用户根本不知道要建它
 *   弱  —— skeleton 里有名字，但没有 foundation 条目讲「形状 / 为什么要有它」
 *   结构 —— foundation 条目缺 shape 或 why 不足 20 字
 *
 * foundation 是本轮新增的关卡字段（名字 / 形状 / 为什么 / 是否契约名），
 * 一个字段同时回答用户的三个问题：建什么、叫什么、为什么。
 */
function contractSignals(level) {
  const apiText = JSON.stringify(level.api ?? [])
  const skeleton = String(level.skeleton ?? '')
  const testsAll = [String(level.tests ?? ''), ...(level.stages ?? []).map((s) => String(s.test ?? ''))].join('\n')
  const codeAll = [String(level.finalCode ?? ''), ...(level.stages ?? []).map((s) => String(s.code ?? ''))].join('\n')
  const names = topNames(codeAll)
  const testDeclared = topNames(testsAll) // 测试自己 const x = … 是遮蔽，不算碰用户的
  const foundation = Array.isArray(level.foundation) ? level.foundation : []
  const declared = new Set()
  for (const f of foundation) if (f?.name) declared.add(String(f.name))

  const undeclared = []
  const noReason = []
  for (const n of names) {
    if (n.length < 2) continue
    if (ASSERT_HELPERS.has(n)) continue // 测试注入的断言函数，不是用户的变量
    if (testDeclared.has(n)) continue
    if (!new RegExp(`\\b${n}\\b`).test(testsAll)) continue // 测试不碰 → 用户随便起名，不用交代
    if (new RegExp(`\\b${n}\\b`).test(apiText)) continue // 写进 api 的是真契约，本就该叫这个
    if (!new RegExp(`\\b${n}\\b`).test(skeleton)) { undeclared.push(n); continue }
    if (!declared.has(n)) noReason.push(n)
  }

  const badFoundation = foundation.filter(
    (f) => !f?.name || !f?.shape || String(f?.why ?? '').trim().length < 20
  )
  return { undeclared, noReason, badFoundation }
}

/**
 * S10：前置知识没落到「步」上 —— 整关一次性铺开。
 *
 * 现状（实测）：`prereq` 是**关卡级**数组，`ProjectStage` 结构里根本没有 prereq 字段
 *（[api.ts:169](src/shared/api.ts#L169) 只有 think / hint / vocab / code / caseCount）。
 * 所以前端只能把整关 N 条前置全挂在每一步旁边：
 * [ProjectLevelView.vue:1220](src/renderer/src/views/ProjectLevelView.vue#L1220) 的按钮写着
 * 「这一步要靠的前置知识（{{ level.prereq.length }} 条）」——**文案承诺分步，点开是全部**。
 *
 * 后果不是「有点多」，是「读不动就跳过」，跳过的人写不出第一步的代码，然后以为是自己笨。
 *
 * 三档判据：
 *   硬  —— 有 prereq，但没有任何一步声明自己用哪几条：整包，用户一次面对全关的量
 *   弱  —— 摊到每步仍超载（> 2 条或 > 400 字）：分了步也还是读不完，要继续拆或砍
 *   卡  —— 单条前置 > 400 字：一张卡一张卡地压，该拆成两张或删掉复述
 */
function pacingSignals(level) {
  const prereq = Array.isArray(level.prereq) ? level.prereq : []
  const stages = Array.isArray(level.stages) ? level.stages : []
  if (!prereq.length) return null

  const w = (s) => String(s ?? '').replace(/\s/g, '').length
  const words = prereq.map((p) => w(p?.md))
  const totalWords = words.reduce((a, b) => a + b, 0)
  const stepCount = Math.max(stages.length, 1)

  // 每步声明了要用哪几条（按 id 或 title 引用关级 prereq）
  const assignedIdx = new Set()
  for (const s of stages) {
    for (const ref of Array.isArray(s?.prereq) ? s.prereq : []) {
      const k = prereq.findIndex((p) => String(p?.id ?? '') === String(ref) || String(p?.title ?? '') === String(ref))
      if (k >= 0) assignedIdx.add(k)
    }
  }
  const hasAssign = assignedIdx.size > 0
  const orphans = prereq.filter((_, i) => !assignedIdx.has(i)).map((p) => String(p?.title ?? '(无题)'));

  // 摊到每步的量：没分步时就是全关的量（用户在第 1 步就要面对全部）
  const perStepWords = hasAssign ? totalWords / stepCount : totalWords
  const perStepCount = hasAssign ? prereq.length / stepCount : prereq.length
  const heavyCards = prereq
    .map((p, i) => ({ title: String(p?.title ?? '(无题)'), words: words[i] }))
    .filter((c) => c.words > 400)

  return {
    totalWords, stepCount, perStepWords, perStepCount,
    unassigned: hasAssign ? [] : prereq.map((p) => String(p?.title ?? '(无题)')),
    orphans: hasAssign ? orphans : [],
    heavyCards,
    overloaded: perStepWords > 400 || perStepCount > 2
  }
}

const files = readdirSync(srcDir).filter((f) => f.endsWith('.json')).sort()
const findings = []
let scanned = 0
let badLevels = 0
let severeLevels = 0

for (const f of files) {
  if (only && !f.includes(only)) continue
  const p = JSON.parse(readFileSync(join(srcDir, f), 'utf8'))
  for (const lv of p.levels ?? []) {
    scanned++
    const items = []
    const residual = bareResidual(lv.skeleton)
    const { heavy, light } = gradeResidual(residual)
    if (heavy.length) items.push({ rule: 'S1 skeleton 里有实现（严重）', evidence: heavy.slice(0, 6) })
    if (light.length) items.push({ rule: 'S1-L skeleton 里有空返回占位（轻，可选）', evidence: light.slice(0, 3) })
    const recipes = recipeSignals(lv.skeleton)
    if (recipes.length) items.push({ rule: 'S2 skeleton 里有步骤配方', evidence: recipes })
    const leaks = leakSignals(lv)
    if (leaks.strong.length) {
      items.push({
        rule: 'S3 讲解区抄了答案的整行（强）',
        evidence: leaks.strong.slice(0, 6).map((h) => `${h.where}: ${String(h.line).slice(0, 90)}`)
      })
    }
    if (leaks.weak.length) {
      items.push({
        rule: 'S3-W 讲解区有大段代码（弱，人工巡检）',
        evidence: [`${leaks.weak.length} 处，最多 ${Math.max(...leaks.weak.map((w) => w.lines))} 行实现：${leaks.weak.slice(0, 3).map((w) => w.where).join(' / ')}`]
      })
    }
    const contract = contractSignals(lv)
    if (contract.undeclared.length) {
      items.push({
        rule: 'S9 测试直接读写了题面没交代的名字（严重）',
        evidence: contract.undeclared.slice(0, 8).map((n) => `${n}：测试要用它，skeleton / api 里都没有 → 用户不知道要建它，改名直接判错`)
      })
    }
    if (contract.noReason.length) {
      items.push({
        rule: 'S9-W 名字给了但没讲「是什么 / 为什么」（弱，补 foundation）',
        evidence: contract.noReason.slice(0, 8).map((n) => `${n}：skeleton 里出现，但没有 foundation 条目写明形状与理由`)
      })
    }
    if (contract.badFoundation.length) {
      items.push({
        rule: 'S9-B foundation 条目不全（缺 shape 或 why 不足 20 字）',
        evidence: contract.badFoundation.slice(0, 6).map((f) => `${f?.name ?? '(无名)'}：shape=${f?.shape ? '有' : '缺'} why=${String(f?.why ?? '').trim().length} 字`)
      })
    }
    const pace = pacingSignals(lv)
    if (pace?.unassigned.length) {
      items.push({
        rule: 'S10 前置知识整关一次铺开，没分到步（严重）',
        evidence: [
          `${pace.totalWords} 字 / ${pace.unassigned.length} 条，摊在 ${pace.stepCount} 步上 —— 每一步旁边都挂着整关的全部前置`,
          ...pace.unassigned.slice(0, 5).map((t) => `${t}：没有哪一步声明「我要用这条」`)
        ]
      })
    }
    if (pace && !pace.unassigned.length && pace.overloaded) {
      items.push({
        rule: 'S10-W 分了步但每步仍超载（弱，> 2 条或 > 400 字）',
        evidence: [`每步约 ${Math.round(pace.perStepWords)} 字 / ${pace.perStepCount.toFixed(1)} 条（${pace.totalWords} 字 ${pace.stepCount} 步），读不完就该拆`]
      })
    }
    if (pace?.orphans.length) {
      items.push({
        rule: 'S10-O 关级前置没有任何一步引用（孤儿，白写）',
        evidence: pace.orphans.slice(0, 6).map((t) => `${t}：写了但没有任何一步用它 → 要么删，要么挂到真正需要它的那步`)
      })
    }
    if (pace?.heavyCards.length) {
      items.push({
        rule: 'S10-D 单条前置过长（> 400 字，该拆或砍复述）',
        evidence: pace.heavyCards.slice(0, 6).map((c) => `${c.title}：${c.words} 字`)
      })
    }
    if (items.length) {
      badLevels++
      // severe 只算「起点里给了实现/配方」（S1-heavy + S2），保持上一版口径：
      // S9 单独统计（totals.S9），避免「120/120 全部严重」把排序参考也糊掉
      if (heavy.length || recipes.length) severeLevels++
      findings.push({ project: p.id, file: f, level: lv.id, title: lv.title, items })
    }
  }
}

mkdirSync(outDir, { recursive: true })
// --only 时写到另一个文件：否则分批整改跑一次，就把全量清单覆盖成只剩一个项目了
const outFile = only ? `preset-audit.${only}.json` : 'preset-audit.json'
const has = (x, code) => x.items.some((i) => i.rule.startsWith(code))
const out = {
  generatedAt: new Date().toISOString(),
  scanned,
  badLevels,
  severeLevels,
  totals: {
    S1: findings.filter((x) => has(x, 'S1 ')).length,
    S1L: findings.filter((x) => has(x, 'S1-L')).length,
    S2: findings.filter((x) => has(x, 'S2')).length,
    S3: findings.filter((x) => has(x, 'S3')).length,
    S9: findings.filter((x) => has(x, 'S9 ')).length,
    S9W: findings.filter((x) => has(x, 'S9-W')).length,
    S10: findings.filter((x) => has(x, 'S10 ')).length,
    S10W: findings.filter((x) => has(x, 'S10-W')).length,
    S10D: findings.filter((x) => has(x, 'S10-D')).length
  },
  byProject: Object.fromEntries(
    [...new Set(findings.map((x) => x.project))].map((pid) => {
      const rows = findings.filter((x) => x.project === pid)
      return [pid, { levels: rows.length, S1: rows.filter((r) => has(r, 'S1 ')).length, S2: rows.filter((r) => has(r, 'S2')).length, S3: rows.filter((r) => has(r, 'S3')).length, S9: rows.filter((r) => has(r, 'S9 ')).length, S10: rows.filter((r) => has(r, 'S10 ')).length }]
    })
  ),
  findings
}
writeFileSync(join(outDir, outFile), JSON.stringify(out, null, 2))

if (jsonOnly) {
  console.log(JSON.stringify({ scanned, badLevels, severeLevels, totals: out.totals }))
  process.exit(0)
}

console.log(`扫了 ${scanned} 关：不达标 ${badLevels} 关，其中严重 ${severeLevels} 关`)
console.log(`S1  skeleton 里有实现（严重）：${out.totals.S1} 关`)
console.log(`S1-L skeleton 里只有空返回占位（轻）：${out.totals.S1L} 关`)
console.log(`S2  skeleton 里有步骤配方：${out.totals.S2} 关`)
console.log(`S3  讲解区抄了答案整行（强，需确认）：${out.totals.S3} 关`)
console.log(`S9  测试直接读写题面没交代的名字（严重）：${out.totals.S9} 关`)
console.log(`S9-W 名字给了但没讲「是什么/为什么」：${out.totals.S9W} 关`)
console.log(`S10  前置知识整关一次铺开，没分到步（严重）：${out.totals.S10} 关`)
console.log(`S10-W 分了步但每步仍超载：${out.totals.S10W} 关`)
console.log(`S10-D 单条前置 > 400 字（该拆）：${out.totals.S10D} 关`)
console.log(`清单：data/qa/${outFile}\n`)

for (const f of findings) {
  console.log(`\n■ ${f.project} / ${f.level} ${f.title}`)
  for (const it of f.items) {
    console.log(`   - ${it.rule}`)
    for (const e of it.evidence) console.log(`       ${String(e).slice(0, 110)}`)
  }
}