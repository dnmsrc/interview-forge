/**
 * 学习路线（Atlas 学习模式用）
 * ----------------------------------------------------------------------------
 * 为什么需要这个：树本身是「包含结构」，不是学习顺序。全暗的状态下，新手面对
 * 上千个点不知道从哪下手；而按结构推进（父亮→子亮）也不等于「先易后难」。
 *
 * 这里给出一条有阶段、有先后、难度递增的路线：
 *   - 阶段 = 一组主干 + 难度上限（先让页面上有东西，再学语言，再学框架，最后读源码）
 *   - 阶段内顺序 = 结构前序（父在子前），兄弟之间按难度升序
 *
 * 阶段只是「推荐阅读顺序」，不改变点亮规则：点亮由题库判定或手动标记。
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
    id: 'f1',
    name: '先让页面上有东西',
    hint: 'HTML 决定有什么，CSS 决定长什么样。写出一个能看的静态页面就够',
    trunks: ['HTML 与页面结构', 'CSS 与布局'],
    maxDiff: 2
  },
  {
    id: 'f2',
    name: '让页面动起来',
    hint: 'JavaScript 是前端的语言本体；TypeScript 是在它上面加类型。先会写，再会约束',
    trunks: ['JavaScript 核心', 'TypeScript 类型系统'],
    maxDiff: 2
  },
  {
    id: 'f3',
    name: '它跑在哪、怎么和服务器说话',
    hint: '浏览器怎么把代码变画面、怎么发请求。不懂这层，框架的很多行为只能死记',
    trunks: ['浏览器原理', '网络与通信'],
    maxDiff: 3
  },
  {
    id: 'f4',
    name: '用框架写页面（起步）',
    hint: 'Vue：模板与指令 → 组件。会写标签、绑数据、拆组件，就能做业务了',
    trunks: ['模板与指令', '组件'],
    maxDiff: 2
  },
  {
    id: 'f5',
    name: '用框架写页面（数据驱动）',
    hint: '响应式是 Vue 的地基：先懂数据改了页面为什么自己变，再看生命周期与组合式写法',
    trunks: ['响应式', '组合式 API', '生命周期'],
    maxDiff: 2
  },
  {
    id: 'f6',
    name: '真实项目要用的那层',
    hint: '路由与状态、工程化与生态。多页面、共享数据、构建打包都在这里',
    trunks: ['路由与状态', '工程化与生态'],
    maxDiff: 3
  },
  {
    id: 'f7',
    name: 'Vue 深入到原理',
    hint: '源码级：编译器、渲染器、响应式实现。整枝从难度 3 起，必须放最后',
    trunks: ['底层原理'],
    maxDiff: 5
  },
  {
    id: 'f8',
    name: '换一个框架看',
    hint: 'React 与生态。有了 Vue 的完整经验，再看另一套心智模型才有对照价值',
    trunks: ['React 与生态'],
    maxDiff: 3
  },
  {
    id: 'f9',
    name: '工程、性能与安全',
    hint: '构建与发布、指标与优化、XSS/CSRF/供应链。能上线、上线不塌就靠这一段',
    trunks: ['前端工程化', '性能优化', '前端安全'],
    maxDiff: 4
  },
  {
    id: 'f10',
    name: '跨端与桌面',
    hint: 'Electron、小程序、uniApp、Tauri。同一套前端技术跑在别的容器里',
    trunks: ['跨端与桌面'],
    maxDiff: 4
  }
]

/**
 * 把节点按阶段切分并排序。
 * 兜底阶段收「前面阶段都没覆盖到」的节点——各枝里难度更高的部分，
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
      // 主干名挂在不同层（Vue 的八枝在「Vue 3 全家桶」下面），所以按名字全局找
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
      id: 'f11',
      name: '进阶补全',
      hint: '前面各阶段之外、难度更高的知识点，按需补，不必按顺序',
      trunks: [],
      maxDiff: 5,
      nodes: rest
    })
  }
  return stages
}