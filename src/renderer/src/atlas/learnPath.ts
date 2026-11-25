/**
 * 学习路线（Atlas 学习模式用）
 * ----------------------------------------------------------------------------
 * 为什么需要这个：树本身是「包含结构」，不是学习顺序。全暗的状态下，新手面对
 * 305 个点不知道从哪下手；而按结构推进（父亮→子亮）也不等于「先易后难」。
 *
 * 这里给出一条有阶段、有先后、难度递增的路线：
 *   - 阶段 = 一组主干 + 难度上限（先跑出页面，再懂响应式，最后读源码）
 *   - 阶段内顺序 = 结构前序（父在子前），兄弟之间按难度升序
 *
 * 阶段只是「推荐阅读顺序」，不改变点亮规则：点亮仍然由题库判定或手动标记。
 */
import type { KNode } from './vueMap'

export interface LearnStageDef {
  id: string
  name: string
  /** 这一阶段要达成什么，一句话 */
  hint: string
  /** 阶段包含的主干名，按学习顺序 */
  trunks: string[]
  /** 这一阶段只覆盖到这个难度，更高的留给后续阶段 */
  maxDiff: number
}

export interface LearnStage extends LearnStageDef {
  nodes: KNode[]
}

export const LEARN_STAGES: LearnStageDef[] = [
  {
    id: 's1',
    name: '先写出第一个页面',
    hint: '模板与指令 → 组件。会写标签、绑数据、拆成组件，就够跑出东西了',
    trunks: ['模板与指令', '组件'],
    maxDiff: 2
  },
  {
    id: 's2',
    name: '让页面跟着数据变',
    hint: '响应式是地基：先懂数据改了页面为什么自己变，再看生命周期和组合式写法',
    trunks: ['响应式', '组合式 API', '生命周期'],
    maxDiff: 2
  },
  {
    id: 's3',
    name: '页面多起来之后',
    hint: '路由与状态：多个页面怎么切、跨组件的数据放哪',
    trunks: ['路由与状态'],
    maxDiff: 3
  },
  {
    id: 's4',
    name: '工程化与周边',
    hint: '构建、开发服务器、生态工具。放在这里是因为前面的东西能跑了才看得懂',
    trunks: ['工程化与生态'],
    maxDiff: 3
  },
  {
    id: 's5',
    name: '深入原理',
    hint: '源码级：编译器、渲染器、响应式实现。整枝从难度 3 起，必须放最后',
    trunks: ['底层原理'],
    maxDiff: 5
  }
]

/**
 * 把节点按阶段切分并排序。
 * 兜底阶段收「前面五个阶段都没覆盖到」的节点——各枝里难度更高的部分，
 * 不丢节点，否则会有知识点永远进不了路线。
 */
export function buildStages(nodes: KNode[]): LearnStage[] {
  const children = new Map<string, KNode[]>()
  for (const n of nodes) {
    if (!n.parentId) continue
    const arr = children.get(n.parentId) ?? []
    arr.push(n)
    children.set(n.parentId, arr)
  }
  // 兄弟之间从易到难：同一层里先点难度低的，符合「基础到难」
  for (const arr of children.values()) arr.sort((a, b) => a.diff - b.diff || a.depth - b.depth)
  const roots = nodes.filter((n) => !n.parentId)
  const used = new Set<string>()
  const stages: LearnStage[] = LEARN_STAGES.map((def) => {
    const picked: KNode[] = []
    const walk = (n: KNode): void => {
      if (n.diff <= def.maxDiff) {
        picked.push(n)
        used.add(n.id)
      }
      for (const c of children.get(n.id) ?? []) walk(c)
    }
    for (const trunk of def.trunks) {
      // 主干名挂在第二层（第一层是唯一的 Vue 根），不能只在 roots 里找
      const root = nodes.find((n) => n.name === trunk)
      if (root) walk(root)
    }
    return { ...def, nodes: picked }
  })
  const rest: KNode[] = []
  const walkRest = (n: KNode): void => {
    if (!used.has(n.id)) {
      rest.push(n)
      used.add(n.id)
    }
    for (const c of children.get(n.id) ?? []) walkRest(c)
  }
  for (const r of roots) walkRest(r)
  if (rest.length) {
    stages.push({
      id: 's6',
      name: '进阶补全',
      hint: '前面各阶段之外、难度更高的知识点，按需补，不必按顺序',
      trunks: [],
      maxDiff: 5,
      nodes: rest
    })
  }
  return stages
}

/** 节点落在哪个阶段（用于在画布/详情卡上标「第几阶段」） */
export function stageOf(stages: LearnStage[], node: KNode): LearnStage | undefined {
  return stages.find((s) => s.nodes.some((n) => n.id === node.id))
}