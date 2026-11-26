/**
 * 题库考点 → 知识树节点（点亮映射）
 * ----------------------------------------------------------------------------
 * 为什么要有这张表：题库的「点亮」是后端判的（services/srs.ts：答对两次以上、
 * 且最近两次有达标，node_mastery.lit 置 1），考点 id 形如 `fe.vue.reactivity.proxify`；
 * 而星海树是另一套人工写的层级（现在 1150+ 节点）。两边粒度不同，必须显式对齐，
 * 否则「做了题但树不亮」。不用关键词猜名字：猜错会亮错节点，比不亮更误导。
 *
 * 只映射题库的叶子考点（level 4）。level 3 是 topic 级汇总节点，没有自己的题，
 * lit 永远是 0，映射了也不会亮。
 *
 * 覆盖范围：Vue 37 条 + 其余前端栈 74 条（js/html/css/ts/browser/network/build/
 * perf/eco/electron/uniapp）。没覆盖的考点（题库里还没题目、或树里没有对应的）
 * 走 BANK_TOPIC_TO_BRANCH 兜底到主枝，保证「做过题就有进展」。
 */

export const BANK_NODE_TO_TREE: Record<string, string> = {
  /* ------------------------------- Vue ------------------------------- */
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

  // 性能：树里没有独立的「Vue 性能」枝，落到行为最接近的节点
  'fe.vue.perf.granularity-tools': 'v-memo',
  'fe.vue.perf.virtual-list': '列表渲染的 patch 成本',
  'fe.vue.perf.dom-reuse': '就地复用策略',

  // 生态
  'fe.vue.ecosystem.vue-versions': '版本差异与迁移',
  'fe.vue.ecosystem.vapor-signals': '渐进式的含义',
  'fe.vue.ecosystem.vue-vs-react': '响应式与渲染解耦',

  /* ------------------------------ JavaScript ------------------------------ */
  'fe.js.async.event-loop': '宏任务与微任务',
  'fe.js.async.promise': 'Promise 状态机',
  'fe.js.basics.coercion': '隐式转换',
  'fe.js.basics.types': '七种原始类型',
  'fe.js.dom.dom-api': '重排与重绘',
  'fe.js.dom.event': '事件委托',
  'fe.js.oop.prototype': '原型链的查找',
  'fe.js.oop.this': '四种绑定规则',
  'fe.js.scope.closure': '闭包与内存',
  'fe.js.scope.hoisting': '变量提升',
  // 算法与 ES6+ 两块是后来补的（题库有题、树原先没有）
  'fe.js.dsa.complexity': '大 O 与前端场景的复杂度取舍',
  'fe.js.dsa.hash': '哈希表与 Map、Set 的差异',
  'fe.js.dsa.heap': '堆与优先队列',
  'fe.js.dsa.linear': '数组、链表、栈与队列的选型',
  'fe.js.dsa.sort': '四种经典排序的写法与场景',
  'fe.js.dsa.tree': '树与二叉树的遍历',
  'fe.js.es6.modern': '解构与默认值',

  /* ------------------------------ HTML ------------------------------ */
  'fe.html.form.form-basics': 'label 与控件的关联',
  'fe.html.foundation.block-inline': '块级与行内元素的分类',
  'fe.html.foundation.semantic-tags': '语义化地标与标题层级',

  /* ------------------------------- CSS ------------------------------ */
  'fe.css.box.bfc': 'BFC 与格式化上下文',
  'fe.css.box.box-model': 'content-box 与 border-box',
  'fe.css.foundation.selector-cascade': '优先级权重计算',
  'fe.css.layout.flex': '主轴、交叉轴与换行',
  'fe.css.layout.grid': 'grid-template-columns 与 fr',
  'fe.css.layout.position': 'position 的五个值',
  'fe.css.responsive.media-query': '媒体查询与断点策略',

  /* ---------------------------- TypeScript ---------------------------- */
  'fe.ts.advanced.generics-utility': '泛型约束',
  'fe.ts.advanced.mapped-conditional': '映射类型',
  'fe.ts.type-system.structural-typing': '结构化类型与类型兼容',
  'fe.ts.type-system.type-narrowing': '类型断言与类型守卫',

  /* ------------------------------ 浏览器 ------------------------------ */
  'fe.browser.events.event-loop': '浏览器事件循环与渲染时机',
  'fe.browser.events.input-frame': '长任务与输入延迟',
  'fe.browser.render.pipeline': '从输入 URL 到首帧',
  'fe.browser.render.reflow-repaint': '重排与重绘',
  // 这条考点横跨 Cookie/WebStorage/IndexedDB，落在大块「存储」上而不是某一项
  'fe.browser.storage.local': '存储',
  'fe.browser.v8.engine': 'V8 执行流水线',
  'fe.browser.v8.memory': '内存泄漏的排查路径',
  'fe.browser.worker.thread': 'Web Worker',

  /* ------------------------------- 网络 ------------------------------- */
  'fe.network.optimize.conn-reuse': 'DNS 解析与预取',
  'fe.network.optimize.load-priority': '资源预加载与预连接',
  'fe.network.realtime.sse': '推送方案选型',
  'fe.network.realtime.websocket': 'WebSocket 握手与帧',
  'fe.network.transfer.upload': '大文件上传与分片',
  'fe.network.transport.cache-strategy': '强缓存与协商缓存',
  'fe.network.transport.cors-cookie': 'CORS 简单请求与 OPTIONS 预检',
  'fe.network.transport.http-basics': '请求与响应报文结构',

  /* ------------------------------ 工程化 ------------------------------ */
  'fe.build.bundle.caching': 'chunk 拆分策略',
  'fe.build.bundle.optimization': 'tree-shaking 的生效条件',
  'fe.build.module.esm-cjs': '双包陷阱',
  'fe.build.module.transform': 'esbuild 与 SWC 的分工',
  'fe.build.toolchain.package-manager': 'npm 与 pnpm 的安装原理',
  'fe.build.toolchain.vite': 'Vite 的按需 ESM 与预构建',
  'fe.build.toolchain.webpack': 'Webpack 的 loader 与 plugin 分工',

  /* ------------------------------- 性能 ------------------------------- */
  'fe.perf.loading.critical-path': '关键渲染路径与首屏资源',
  'fe.perf.loading.resource-hint': '图片格式与 srcset',
  'fe.perf.longlist.offload': '长任务与切分',
  'fe.perf.longlist.virtual': '虚拟列表的窗口化实现',
  'fe.perf.metrics.core': 'Core Web Vitals 三项与阈值',
  'fe.perf.metrics.profiling': 'Chrome Performance 面板读法',

  /* --------------------------- 生态 / 跨端 --------------------------- */
  'fe.eco.desktop.tauri': 'Rust 后端与前端通信',
  'fe.eco.react.mechanism': 'Fiber 与可中断渲染',
  'fe.eco.ssr.frameworks': 'RSC 的边界',
  'fe.eco.styles.tailwind': 'Tailwind 的扫描与生成',
  'fe.electron.ipc.channels': 'IPC 的 invoke 与 handle',
  'fe.electron.process.model': '主进程与渲染进程的分工',
  'fe.electron.security.csp': '安全清单与自查',
  'fe.electron.ship.native-os': '托盘与全局快捷键',
  'fe.electron.ship.package': '打包、签名与公证',
  'fe.uniapp.compile.conditional': '条件编译',
  'fe.uniapp.compile.cross-platform': '跨端编译原理',
  'fe.uniapp.ecosystem.cross-framework': '跨端方案选型',
  'fe.uniapp.mini.lifecycle': '页面生命周期与页面栈',
  'fe.uniapp.mini.runtime': '双线程模型'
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
  perf: '性能优化',
  ecosystem: '工程化与生态',
  // 非 Vue 栈：题库有题但树里暂时对不上的，按 topic 落到对应主干
  async: 'JavaScript 核心',
  basics: 'JavaScript 核心',
  scope: 'JavaScript 核心',
  oop: 'JavaScript 核心',
  dom: 'JavaScript 核心',
  dsa: 'JavaScript 核心',
  es6: 'JavaScript 核心',
  box: 'CSS 与布局',
  layout: 'CSS 与布局',
  responsive: 'CSS 与布局',
  foundation: 'CSS 与布局',
  'type-system': 'TypeScript 类型系统',
  advanced: 'TypeScript 类型系统',
  form: 'HTML 与页面结构',
  events: '浏览器原理',
  render: '浏览器原理',
  storage: '浏览器原理',
  worker: '浏览器原理',
  v8: '浏览器原理',
  transport: '网络与通信',
  realtime: '网络与通信',
  optimize: '网络与通信',
  bundle: '前端工程化',
  module: '前端工程化',
  toolchain: '前端工程化',
  loading: '性能优化',
  longlist: '性能优化',
  metrics: '性能优化',
  mini: '跨端与桌面',
  compile: '跨端与桌面',
  ipc: '跨端与桌面',
  process: '跨端与桌面',
  security: '前端安全',
  ship: '跨端与桌面',
  ssr: 'React 与生态',
  styles: '前端工程化',
  desktop: '跨端与桌面'
}

/**
 * 补充映射：题库考点对树节点的覆盖只有 111 条，HTML 这一支更是只有 3 个叶子考点，
 * 但树里 DOCTYPE / charset / viewport / enctype 这些节点都有讲解、也确实是考点内容。
 * 这里把它接回语义最近的那个考点，而不是留给「无 node 参数 → 全库随机」。
 *
 * 只补语义确实被考纲覆盖的：semantic-tags 的 summary 明写「html/head/body 结构、
 * meta charset/viewport」；form-basics 明写「input 常用 type、required/pattern 原生校验」。
 * 补不准比不补更误导，所以不为了覆盖率硬塞。
 */
export const TREE_TO_BANK_EXTRA: Record<string, string> = {
  // 文档骨架 → 语义化标签与文档骨架（DOCTYPE/meta/常用标签）
  'DOCTYPE 与渲染模式': 'fe.html.foundation.semantic-tags',
  '怪异模式与标准模式的差异': 'fe.html.foundation.semantic-tags',
  'head 与 meta 的解析约定': 'fe.html.foundation.semantic-tags',
  'charset 为什么必须早出现': 'fe.html.foundation.semantic-tags',
  'viewport 与移动端视口': 'fe.html.foundation.semantic-tags',
  'viewport-fit 与安全区': 'fe.html.foundation.semantic-tags',
  'meta 与 SEO 基础': 'fe.html.foundation.semantic-tags',
  // 表单 → 表单元素、label 关联与原生校验
  'input 类型的选择': 'fe.html.form.form-basics',
  'number 类型的坑': 'fe.html.form.form-basics',
  '原生约束校验': 'fe.html.form.form-basics',
  'checkValidity 与 reportValidity': 'fe.html.form.form-basics',
  'setCustomValidity 与自定义提示': 'fe.html.form.form-basics',
  '表单提交与 enctype': 'fe.html.form.form-basics',
  'enctype 与 multipart 编码': 'fe.html.form.form-basics'
}

/**
 * 严格命中：题库考点与树节点本来就是同一个东西（人工对齐过的 111 条）。
 * 「练这个考点」这句话只允许在这种命中时说，否则就是「点 A 出 B」。
 */
export const TREE_TO_BANK_NODE_STRICT: Record<string, string> = Object.fromEntries(
  Object.entries(BANK_NODE_TO_TREE).map(([bankId, treeName]) => [treeName, bankId])
)

/** 「练这个考点」需要反查：树节点名 → 题库考点 id（严格命中 + 语义相近的补充映射） */
export const TREE_TO_BANK_NODE: Record<string, string> = {
  ...TREE_TO_BANK_NODE_STRICT,
  ...TREE_TO_BANK_EXTRA
}

/** 关卡地图用：树节点名 → 主枝名（点亮时未命中具体节点也能归到枝上） */
export const TREE_NODE_TO_BRANCH: Record<string, string> = (() => {
  const out: Record<string, string> = {}
  for (const name of Object.keys(TREE_TO_BANK_NODE)) {
    const topic = TREE_TO_BANK_NODE[name].split('.')[2] ?? ''
    out[name] = BANK_TOPIC_TO_BRANCH[topic] ?? ''
  }
  return out
})()