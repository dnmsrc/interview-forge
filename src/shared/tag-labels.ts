/**
 * 受控标签的中文显示名：知识图谱节点的 stack / topic 字面量 → 人话。
 *
 * 为什么单独立一份而不是留在某个 service 里：
 *   「这关属于哪个技术、哪个主题」这句话在项目闯关、手写代码、图谱筛选三处都要说，
 *   而显示名必须只有一份——三处各写一张表，就会出现同一个 stack 在三个页面上叫三个名字。
 *
 * 为什么只有这两个维度：
 *   这两个字面量与 content/nodes 里的 stack / topic 完全同源，所以标签天然能跳到图谱节点。
 *   不用「Proxy 拦截与懒代理」这类句子当标签：那种词既筛选不了、也没人看得懂。
 *
 * 没登记的字面量直接露出原始 id，让人来补表，绝不每处现编一个近义词。
 */

/** 技术栈：回答「这是哪个技术的关」 */
export const STACK_LABEL: Record<string, string> = {
  ai: 'AI', algo: '算法', be: '后端', browser: '浏览器', build: '构建', css: 'CSS',
  data: '数据处理', design: '系统设计', devops: '运维部署', eco: '前端生态',
  electron: 'Electron', eval: '评测', fe: '前端', harness: 'Agent 框架', html: 'HTML',
  java: 'Java', js: 'JavaScript', memory: '记忆', micro: '微服务', mq: '消息队列',
  mysql: 'MySQL', net: '网络', network: '网络', node: 'Node.js', os: '操作系统',
  perf: '性能', python: 'Python', rag: 'RAG', redis: 'Redis', seceq: '安全',
  serving: '推理服务', spring: 'Spring', tools: '工具调用', train: '训练',
  ts: 'TypeScript', uniapp: 'uni-app', vue: 'Vue',
  // 2026-11 图谱补缺新增：数据访问层、服务端工程、设计模式、数据库原理、编译原理、提示词工程
  mybatis: 'MyBatis', pattern: '设计模式', prompt: '提示词', server: '服务端', db: '数据库', compiler: '编译原理',
}

/** 主题：回答「考这个技术的哪一块」 */
export const TOPIC_LABEL: Record<string, string> = {
  advanced: '进阶', 'agent-loop': 'Agent 循环', 'agent-orchestration': 'Agent 编排',
  'ai-warstory': 'AI 实战', aop: 'AOP', arch: '架构', async: '异步', auth: '认证',
  basics: '基础', 'be-warstory': '后端实战', box: '盒模型', bundle: '打包', cache: '缓存',
  capacity: '容量估算', cases: '案例', cicd: 'CI/CD', collection: '集合', communication: '通信',
  compile: '编译', compiler: '编译器', complexity: '复杂度', composition: '组合式 API',
  concurrency: '并发', concurrent: '并发', core: '核心', crypto: '加密', data: '数据',
  'data-warstory': '数据实战', desktop: '桌面端', 'distributed-tx': '分布式事务', dns: 'DNS',
  'dns-overview': 'DNS 概览', docker: 'Docker', dom: 'DOM', dsa: '数据结构', ecosystem: '生态',
  es6: 'ES6', 'evaluation-qa': '评估问答', events: '事件', 'fe-warstory': '前端实战',
  'finetune-vs-rag': '微调 vs RAG', form: '表单', foundation: '基础', governance: '治理',
  graph: '图', http: 'HTTP', 'http-overview': 'HTTP 概览', iac: 'IaC', index: '索引',
  'infer-serving': '推理服务', io: 'IO', ioc: 'IoC', ipc: 'IPC',
  'jdbc-type-mapping': 'JDBC 类型映射', jvm: 'JVM', k8s: 'K8s', layout: '布局',
  lifecycle: '生命周期', limit: '限流', linear: '线性结构', linux: 'Linux', llm: 'LLM',
  loading: '加载', log: '日志', longlist: '长列表', memory: '内存', 'memory-skill': '记忆与技能',
  metrics: '指标', mini: '小程序', module: '模块化', 'mq-dedup': '消息去重', mvc: 'MVC',
  mysql: 'MySQL', network: '网络', observ: '可观测', oop: '面向对象', optimize: '优化',
  paradigm: '范式', perf: '性能', persist: '持久化', process: '进程', react: 'React',
  reactivity: '响应式', realtime: '实时', reliability: '可靠性', render: '渲染',
  responsive: '响应式布局', 'retrieval-pipeline': '检索管线', router: '路由', runtime: '运行时',
  scheduler: '调度', scope: '作用域', 'sec-eng': '安全工程', security: '安全',
  sharding: '分库分表', ship: '交付', sort: '排序', ssr: 'SSR', state: '状态管理',
  storage: '存储', styles: '样式', sync: '同步', tcpip: 'TCP/IP', 'tcpip-overview': 'TCP/IP 概览',
  'tool-calling': '工具调用', toolchain: '工具链', transaction: '事务', transfer: '传输',
  transport: '传输层', tree: '树', 'type-system': '类型系统', v8: 'V8', web: 'Web', worker: 'Worker',
  // 2026-11 图谱补缺新增主题
  animation: '动画', compare: '框架对照', db: '数据库', framework: '框架', mybatis: 'MyBatis',
  pattern: '设计模式', prompt: '提示词', server: '服务端',
}

/**
 * 关卡环节：回答「这一关在整条链路里负责哪一步」。
 *
 * 为什么关卡不能沿用上面的 stack / topic：
 *   一道题整题都是「Vue / 响应式」，九关每关都标上它，等于九张卡贴同一个标签——
 *   标签这时不是分类，是噪音，筛也筛不出东西。所以关卡换一个维度：题目的标签说
 *   「我在练什么技术」，关卡的标签说「这一步在链条里干什么」，一关恰好一个，九关九个不同的值。
 *
 * 这组值描述的是「实现环节」而不是某道题的剧情，别的题（手写 Promise、手写 diff）也能直接用，
 * 所以它是一套可复用的受控枚举，不是这张地图现编的九个形容词。
 */
export const stackLabel = (id: string | null | undefined): string => (id ? (STACK_LABEL[id] ?? id) : '')
export const topicLabel = (id: string | null | undefined): string => (id ? (TOPIC_LABEL[id] ?? id) : '')