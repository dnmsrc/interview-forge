/**
 * Vue 知识树（Atlas 用）
 * ----------------------------------------------------------------------------
 * 这不是题库里的考点，是单独写的一棵 Vue 知识树：从语法基础一路长到编译器与渲染器。
 * 为什么单独写：题库按「一道题一个考点」组织，粒度天然是扁的；这里要的是枝干分叉，
 * 只有一条「谁由谁衍生」的骨架才撑得起空间布局。
 *
 * 数据用缩进 DSL 而不是 JSON：一是能一眼看出层级是否长歪，二是改一个名字不用动括号。
 *
 * 行格式：`名称 @难度 |一句话说明`
 *   - 缩进两个空格一层
 *   - @1..@5 难度（1 入门 / 2 基础 / 3 熟练 / 4 进阶 / 5 源码级），不写则继承父节点
 *   - | 之后是说明，可省略
 *
 * 关系段落用 `--- relations ---` 分隔，一行一条：
 *   `甲 > 乙 : prereq`   甲是先修，乙由甲衍生/需要甲
 *   `甲 - 乙 : contrast` 两者容易混（对比）
 *   `甲 ! 乙 : pitfall`  甲用错会踩到乙这个坑
 */

export type EdgeType = 'prereq' | 'extends' | 'contrast' | 'pitfall' | 'practice' | 'relate'

export interface KNode {
  id: string
  name: string
  parentId: string | null
  depth: number
  diff: number
  desc: string
  /** 子树节点数（含自己），布局与 LOD 都要用 */
  size: number
}

export interface KEdge {
  from: string
  to: string
  type: EdgeType
}

export interface VueKnowledge {
  nodes: KNode[]
  edges: KEdge[]
  byName: Map<string, KNode>
  roots: KNode[]
}

const LINE_RE = /^(.+?)(?:\s+@(\d))?(?:\s*\|(.*))?$/

export function parseKnowledge(src: string, idPrefix = 'k'): VueKnowledge {
  const nodes: KNode[] = []
  const edges: KEdge[] = []
  const byName = new Map<string, KNode>()
  const stack: KNode[] = []
  let seq = 0
  let inRelations = false

  for (const rawLine of src.split('\n')) {
    const line = rawLine.replace(/\s+$/, '')
    if (!line.trim()) continue
    if (line.trim() === '--- relations ---') {
      inRelations = true
      continue
    }

    if (inRelations) {
      const m = line.trim().match(/^(.+?)\s+([>!]|-)\s+(.+?)(?:\s*:\s*(\w+))?$/)
      if (!m) throw new Error(`关系行看不懂: ${line.trim()}`)
      const [, a, op, b, explicit] = m
      const na = byName.get(a.trim())
      const nb = byName.get(b.trim())
      if (!na) throw new Error(`关系里找不到节点「${a.trim()}」`)
      if (!nb) throw new Error(`关系里找不到节点「${b.trim()}」`)
      // 符号给默认语义，显式写的 : type 覆盖它（> 也可能是 extends）
      const t = (explicit || (op === '>' ? 'prereq' : op === '-' ? 'contrast' : 'pitfall')) as EdgeType
      if (!['prereq', 'extends', 'contrast', 'pitfall', 'practice', 'relate'].includes(t)) {
        throw new Error(`未知关系类型 ${t}: ${line.trim()}`)
      }
      edges.push({ from: na.id, to: nb.id, type: t })
      continue
    }

    // 缩进只在空格上算：tab 会让层级判断静默错位，这里直接拒绝
    if (line.startsWith('\t')) throw new Error(`不要用 tab 缩进: ${line.trim()}`)
    const indent = line.length - line.trimStart().length
    if (indent % 2 !== 0) throw new Error(`缩进必须是 2 的倍数: ${line.trim()}`)
    const depth = indent / 2

    const m = line.trim().match(LINE_RE)
    if (!m) throw new Error(`行看不懂: ${line.trim()}`)
    const name = m[1].trim()
    const diffRaw = m[2] ? Number(m[2]) : null
    const desc = (m[3] || '').trim()
    if (!name) throw new Error(`空名称: ${line.trim()}`)
    if (byName.has(name)) throw new Error(`节点重名（关系靠名字连接，必须唯一）: ${name}`)

    while (stack.length > depth) stack.pop()
    const parent = stack.length === depth ? stack[depth - 1] ?? null : stack[stack.length - 1] ?? null
    if (depth > 0 && !parent) throw new Error(`层级跳空: ${line.trim()}`)
    if (parent && parent.depth !== depth - 1) throw new Error(`层级跳空: ${line.trim()}`)

    const node: KNode = {
      id: `${idPrefix}${seq++}`,
      name,
      parentId: parent ? parent.id : null,
      depth,
      diff: diffRaw ?? (parent ? parent.diff : 1),
      desc,
      size: 1
    }
    nodes.push(node)
    byName.set(name, node)
    if (depth === stack.length) stack.push(node)
    else stack[depth] = node
    stack.length = depth + 1
  }

  // 子树规模：倒序累加，一次搞定
  const byId = new Map(nodes.map((n) => [n.id, n]))
  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i]
    if (n.parentId) {
      const p = byId.get(n.parentId)!
      p.size += n.size
    }
  }

  return { nodes, edges, byName, roots: nodes.filter((n) => !n.parentId) }
}