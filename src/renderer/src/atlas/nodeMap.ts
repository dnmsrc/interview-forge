/**
 * 题库 Vue 考点 → 知识树节点（点亮映射）
 * ----------------------------------------------------------------------------
 * 为什么要有这张表：题库的「点亮」是后端判的（services/srs.ts：答对两次以上、
 * 且最近两次有达标，node_mastery.lit 置 1），考点 id 形如 `fe.vue.reactivity.proxify`；
 * 而这里的星海树是另一套人工写的层级（305 个节点）。两边粒度不同，必须显式对齐，
 * 否则「做了题但树不亮」。不用关键词猜名字：猜错会亮错节点，比不亮更误导。
 *
 * 只映射题库的叶子考点（level 4）。level 3 是 topic 级汇总节点，没有自己的题，
 * lit 永远是 0，映射了也不会亮。
 *
 * 落不到具体节点的考点（题库里有、树里还没写）走 BANK_TOPIC_TO_BRANCH 兜底到主枝，
 * 保证「做过题就有进展」，不会白做。
 */

export const BANK_NODE_TO_TREE: Record<string, string> = {
  // 响应式
  'fe.vue.reactivity.proxify': 'Proxy 拦截',
  'fe.vue.reactivity.effect-dep': '依赖数据结构',
  'fe.vue.reactivity.computed-watch': 'computed 的缓存',
  'fe.vue.reactivity.ref-family': 'RefImpl 结构',

  // 调度
  'fe.vue.scheduler.flush-jobs': 'scheduler 调度器',
  'fe.vue.scheduler.nexttick': 'nextTick 的用途',
  'fe.vue.scheduler.watcher-flush': 'flush 时机',

  // 编译器
  'fe.vue.compiler.ast-pipeline': '模板编译三步',
  'fe.vue.compiler.block-tree': 'Block Tree',
  'fe.vue.compiler.static-hoist': '静态提升',
  'fe.vue.compiler.slot-compile': '插槽内容的编译位置',

  // 渲染器
  'fe.vue.runtime.update-flow': 'patch 流程',
  'fe.vue.runtime.diff-key': 'diff 算法',
  'fe.vue.runtime.custom-renderer': '自定义渲染器',
  'fe.vue.runtime.builtin-components': 'keep-alive',

  // 组合式 API
  'fe.vue.composition.setup-lifecycle': 'setup 的执行时机',
  'fe.vue.composition.options-vs-composition': '组合函数替代 mixin',
  'fe.vue.composition.composable-design': '组合函数的清理',
  'fe.vue.composition.sfc-macros': '编译宏',

  // 组件通信
  'fe.vue.communication.props-emit': '组件事件 emit',
  'fe.vue.communication.attrs-expose': 'attrs 透传',
  'fe.vue.communication.provide-inject': 'provide 与 inject',
  'fe.vue.communication.slot-advanced': '作用域插槽',

  // 生命周期
  'fe.vue.lifecycle.mount-unmount': 'beforeMount 与 mounted',
  'fe.vue.lifecycle.keepalive': 'onActivated 与 onDeactivated',

  // 状态管理
  'fe.vue.state.pinia-vs-vuex': '与 Vuex 的差异',
  'fe.vue.state.pinia-internals': '核心三件套',
  'fe.vue.state.setup-store': 'defineStore 的两种写法',

  // 路由
  'fe.vue.router.history-mode': 'history 与 hash',
  'fe.vue.router.navigation-guard': '守卫执行顺序',
  'fe.vue.router.dynamic-routes': '路由级懒加载',

  // 性能：树里没有独立的「性能」枝，落到行为最接近的节点
  'fe.vue.perf.granularity-tools': 'v-memo',
  'fe.vue.perf.virtual-list': '列表渲染的 patch 成本',
  'fe.vue.perf.dom-reuse': '就地复用策略',

  // 生态
  'fe.vue.ecosystem.vue-versions': '版本差异与迁移',
  'fe.vue.ecosystem.vapor-signals': '渐进式的含义',
  'fe.vue.ecosystem.vue-vs-react': '响应式与渲染解耦'
}

/** 考点落不到具体节点时，按 topic 兜底到主枝名 */
export const BANK_TOPIC_TO_BRANCH: Record<string, string> = {
  reactivity: '响应式',
  scheduler: '响应式',
  compiler: '底层原理',
  runtime: '底层原理',
  composition: '组合式 API',
  communication: '组件',
  lifecycle: '生命周期',
  state: '路由与状态',
  router: '路由与状态',
  perf: '工程化与生态',
  ecosystem: '工程化与生态'
}

/** 「练这个考点」需要反查：树节点名 → 题库考点 id（一对一取第一个） */
export const TREE_TO_BANK_NODE: Record<string, string> = Object.fromEntries(
  Object.entries(BANK_NODE_TO_TREE).map(([bankId, treeName]) => [treeName, bankId])
)