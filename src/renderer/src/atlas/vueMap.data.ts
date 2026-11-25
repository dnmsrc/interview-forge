/**
 * Vue 知识树数据（缩进 DSL，格式见 vueMap.ts）
 * 只覆盖 Vue 3：Vue 2 的差异单独挂在「底层原理」下的迁移枝里，不混进主树。
 */
const RAW = String.raw`
模板与指令 @1
  模板语法 @1
    文本插值 @1 |双大括号，把表达式结果转成字符串显示
      插值表达式不是语句 @1 |不能 if/for，只能是表达式；需要逻辑就上计算属性
    原始 HTML @2 |v-html，跳过转义直接插入
      v-html 的 XSS 面 @4 |内容来自用户输入就等于 XSS，只在可信来源上用
    属性绑定 @1 |v-bind 与简写 :
      同名简写 @1 |:id 等价于 :id="id"
      布尔属性 @2 |disabled/checked 绑 false 时属性会整个移除
      动态属性名 @3 |v-bind:[key]，key 变化会重新绑定
    class 与 style 绑定 @2 |对象 / 数组 / 字符串三种写法
      class 对象语法 @2 |:class="{ on: isOn }"
      class 数组语法 @2 |与静态 class 合并
      style 对象与数组 @2 |数组是合并语义，同名属性后者覆盖
    表达式限制 @2 |模板里只能写表达式，不能声明变量、不能调用有副作用的方法
  内置指令 @1
    条件渲染 v-if @1 |真正的创建/销毁，带切换开销
      v-else-if 与 v-else @1 |必须紧贴在 v-if 后面
      template 上的 v-if @2 |不产生额外 DOM 节点
    v-show @2 |display:none 切换，初始渲染成本高、切换成本低
      v-show 与 v-if 的取舍 @3 |频繁开关用 v-show，条件很少变用 v-if
    列表渲染 v-for @1
      v-for 的三种数据源 @2 |数组 / 对象 / 数字
      v-for 的 key @2 |key 是复用依据，不是索引
        key 用 index 的后果 @4 |列表插入或排序时状态错位、输入框串位
      就地复用策略 @3 |Vue 默认复用同位置节点，key 让它改按身份匹配
    v-model @2 |表单双向绑定
      v-model 的本质 @3 |:modelValue + @update:modelValue 的语法糖
      修饰符 lazy/number/trim @2 |change 时同步 / 转数字 / 去首尾空格
      组件上的 v-model @2 |默认 prop 是 modelValue，可改参数名
      多个 v-model @3 |v-model:title、v-model:content
    v-on @1 |@ 事件绑定
      事件修饰符 @2 |stop/prevent/once/capture/self/passive，可串联
      修饰符顺序 @3 |顺序有意义：@click.self.prevent 先判 self
    v-slot @2 |插槽内容的分发
    v-pre @3 |跳过编译，原样输出大括号
    v-once @3 |只渲染一次，之后当静态内容
    v-memo @4 |依赖数组不变就跳过整个子树更新
    自定义指令 @3 |directive 对象，含钩子与 binding
      指令钩子 @4 |mounted/updated/beforeUnmount/unmounted
      binding 对象 @4 |value/oldValue/arg/modifiers
      指令没有自己的作用域 @4 |拿不到组件实例，要传进来
  事件处理 @1
    内联处理器 @1 |@click="count++"
    方法处理器 @1 |@click="handler"，自动传原生事件
    传参与事件一起用 @2 |@click="fn($event, id)"
    键盘修饰符 @2 |.enter/.tab/.esc/.space/.delete 与自定义按键名
    鼠标修饰符 @2 |.left/.right/.middle
    系统修饰键 @3 |.ctrl/.alt/.shift/.meta 组合
  渲染细节 @2
    v-if 与 v-for 谁先 @4 |Vue 3 里 v-if 优先级更高，v-if 里拿不到 v-for 的变量
    列表渲染的 patch 成本 @4 |无 key 的列表在插入时要逐个比对
    textarea 插值 @2 |用 v-model，插值不会生效
    静态内容不参与 diff @3 |编译期提升为常量
响应式 @3
  响应式基础 @1
    ref 与 reactive @2
      ref 的 .value @1 |脚本里要 .value，模板里自动解包
      reactive 只能用于对象 @2 |原始值会被忽略
      ref 与 reactive 的选型 @3 |统一用 ref 能避免解包歧义
    解构丢失响应性 @4 |从 reactive 解构出来的原始值是快照
      toRefs 保住响应性 @3 |把对象的每个属性变成 ref
      toRef 单个属性 @3 |保留对原对象的引用
      storeToRefs 同理 @3 |Pinia 的 state/getters 解构必须先 toRefs
    shallowRef 与 shallowReactive @4 |只追踪第一层，大对象省开销
    readonly 与浅只读 @4 |防止下游改上游状态
    ref 在 reactive 里的解包 @4 |a.ref 会变成 a.ref.value，容易混
    响应式丢失的三种场景 @4 |解构、传原始值、替换整个对象
  计算属性 @2
    computed 的缓存 @2 |依赖不变就不重算
    computed 的 setter @3 |可写计算属性，set 里反向改源
    computed 与方法的差别 @3 |方法每次渲染都执行，computed 有缓存
    computed 里不要做副作用 @4 |只读语义，副作用交给 watch
    computed 链式依赖 @3 |A 依赖 B 依赖 C，缓存逐级生效
  侦听器 @2
    watch 与 watchEffect @3 |声明依赖 vs 自动收集依赖
    deep 深度侦听 @2 |嵌套对象变化，reactive 对象默认深
    immediate @2 |首次立即执行
    flush 时机 @4 |pre/post/sync，决定回调相对 DOM 更新的顺序
    侦听多个源 @3 |数组形式，回调收到新值数组
    onCleanup 清理副作用 @4 |取消上一次请求，避免竞态
    停止侦听 @3 |返回的 stop 函数
    watch 侦听不到的东西 @4 |原始值要包 getter，否则拿不到变化
  副作用与调度 @4
    effect 与 effectScope @4 |effect 是底层单元，scope 批量销毁
    track 与 trigger @5 |依赖收集与派发的两个入口
    scheduler 调度器 @5 |决定 trigger 之后是同步还是进队列
    nextTick 的用途 @3 |等 DOM 更新完成再读布局
    微任务队列 @4 |更新是批量的，同一 tick 内多次改只渲染一次
  常见陷阱 @4
    无限循环侦听 @4 |watch 里改自己依赖的值
    深层对象性能 @4 |大数组 deep watch 开销高，改用浅比较或版本号
    循环里的 ref 堆积 @4 |v-for 里建 ref 要在卸载时清
组件 @2
  组件基础 @1
    单文件组件结构 @1 |template + script setup + style scoped
    props 声明 @2 |对象形式才能加类型与默认值
      props 校验 @3 |type/required/default/validator
      withDefaults @3 |script setup 下给可选 props 定默认值
      单向数据流 @3 |子组件不能直接改 props，要 emit
    组件注册 @1 |script setup 自动注册，局部导入即用
    组件命名 @2 |PascalCase 用于模板，kebab-case 用于 DOM 内模板
    inheritAttrs 与 $attrs @3 |禁止属性自动挂到根节点
    多根节点 @3 |fragment 组件，属性透传需要显式绑定
    组件 v-model @2 |modelValue 与 update:modelValue
    组件事件 emit @2 |defineEmits，父组件用 @event 接收
  插槽 @2
    默认插槽 @2 |slot 出口，没有内容时显示后备内容
    具名插槽 @2 |v-slot:name 与 #name
    作用域插槽 @3 |子组件把数据通过 slot props 交给父级渲染
    动态插槽名 @3 |v-slot:[name]
    插槽与 props 的取舍 @3 |插槽传结构，props 传数据
    插槽内容的编译位置 @4 |父模板编译，所以能访问父作用域
  组件通信 @2
    props 下行 @1 |最常见，显式
    emit 上行 @1 |子改父的唯一正道
    provide 与 inject @3 |跨层级传值，不必逐层透传
    attrs 透传 @3 |包装组件把属性和事件继续往下传
    ref 访问子组件 @2 |defineExpose 之后父级才能拿到方法
    mitt 事件总线 @3 |无关系组件通信，Vue 3 不再内置
    事件总线被移除的原因 @4 |隐式依赖、难追踪、和响应式重复
  动态与异步 @3
    component is @2 |动态组件切换
    keep-alive @3 |缓存组件实例，保住状态与滚动位置
      include 与 exclude @3 |按组件名过滤
      max 上限 @4 |LRU 淘汰，防止缓存无限涨
    defineAsyncComponent @3 |按需加载，含 loading/error/延迟
    Suspense @4 |等待异步依赖，配 async setup
    Teleport @3 |把子树渲染到 DOM 别处，弹层常用
  组件进阶 @4
    递归组件 @3 |组件引用自己，必须能终止
    函数式组件 @4 |无状态，render 函数返回 vnode
    onErrorCaptured @4 |捕获子孙组件错误，做兜底 UI
    组件实例与生命周期顺序 @4 |父 beforeMount 在子 mounted 之前
    组件 key 强制重建 @4 |改 key 等于销毁重建，用来重置状态
组合式 API @3
  setup 函数 @2
    setup 的执行时机 @3 |比 beforeCreate 更早，此时实例还没完全建立
    setup 里的 this @3 |拿不到组件实例，别指望 Options API 那套
    setup 返回值 @2 |返回对象暴露给模板，返回函数则当 render
    顶层 await 与 Suspense @4 |async setup 必须被 Suspense 包裹
  script setup 语法糖 @2
    编译宏 @2 |defineProps / defineEmits
    宏不是运行时函数 @4 |不需要 import，编译期就被抹掉
    defineExpose @3 |显式暴露给父级的 ref 访问
    defineOptions @3 |设置 name/inheritAttrs 等选项
    defineSlots @4 |给插槽加类型
    defineModel @4 |v-model 的编译器宏封装
  组合函数 composables @3
    命名约定 use 前缀 @2 |约定俗成，便于识别与自动导入
    有状态与无状态 @3 |内部持有 ref 还是纯函数
    组合函数替代 mixin @3 |来源清晰，不再有命名冲突和隐式依赖
    返回值形态 @4 |返回 ref 还是 reactive，决定调用方怎么解构
    组合函数的清理 @3 |内部注册的监听要在作用域销毁时清理
  依赖注入 @3
    provide 与 inject 基础 @2 |祖先提供、后代消费
    inject 默认值 @3 |第二参数兜底，避免拿到 undefined
    Symbol 作为 key @4 |避免字符串键冲突
    提供响应式值 @3 |provide ref 或 reactive，下游才会跟着变
    应用级 provide @4 |app.provide，插件与库常用
  组合式钩子注册 @3
    onMounted @1 |DOM 可用，请求与初始化放这里
    onUnmounted @1 |清理定时器、监听、连接
    onBeforeUpdate 与 onUpdated @2 |更新前后，读 DOM 布局用
    onActivated 与 onDeactivated @3 |只在 keep-alive 内有意义
    钩子必须同步注册 @4 |await 之后再注册会丢失当前实例
生命周期 @2
  选项式生命周期 @2
    beforeCreate 与 created @3 |Vue 3 仍可用，等价于 setup 内的不同阶段
    beforeMount 与 mounted @1 |挂载前拿不到真实 DOM
    beforeUpdate 与 updated @2 |数据改完、DOM 已同步之后
    beforeUnmount 与 unmounted @1 |卸载前还能访问实例
  父子顺序 @3
    首次渲染的顺序 @4 |父创建 → 子创建 → 子挂载 → 父挂载
    更新时的顺序 @4 |父 beforeUpdate → 子更新 → 父 updated
    卸载时的顺序 @4 |父 beforeUnmount → 子卸载 → 父 unmounted
  副作用清理 @2
    定时器与监听器 @1 |不清就是内存泄漏
    事件总线订阅 @3 |组件卸载时取消订阅
    keep-alive 下不触发卸载 @3 |要清的东西放 deactivated
  数据请求模式 @3
    onMounted 中请求 @2 |最常见，简单直接
    watch 触发请求 @3 |参数变化重新拉取
    竞态与取消 @4 |快速切换时旧响应覆盖新结果，用 AbortController 或序号
    加载与错误状态 @2 |loading / error / data 三态显式建模
路由与状态 @3
  Vue Router 4 @2
    路由表 @2 |routes 数组，懒加载用动态 import
    嵌套路由 @2 |children 与父级 router-view 配合
    动态参数 @2 |/user/:id，参数变化不重建组件
    通配与 404 @2 |/:pathMatch(.*)* 兜底
    导航方式 @2
      声明式 router-link @1 |带 active 类，可自定义渲染
      编程式导航 @2 |push / replace / go
    导航守卫 @3
      全局前置与后置 @3 |beforeEach / afterEach
      路由独享守卫 @3 |beforeEnter
      组件内守卫 @3 |beforeRouteEnter 等
      守卫执行顺序 @4 |全局 → 独享 → 组件内，redirect 会重跑
    滚动行为 @3 |scrollBehavior 控制回退位置
    过渡动画 @3 |router-view 外包 transition
    参数传递 @3
      props 解耦 @3 |把路由参数变成组件 props，组件不再依赖路由
      query 与 params 的差别 @3 |query 在 URL 上、params 是路径段
    路由模式 @3
      history 与 hash @3 |history 需要服务端回退配置
      部署 base @3 |子路径部署要同时改 base
    路由级懒加载 @2 |按路由拆 chunk，首屏更小
  Pinia @3
    defineStore 的两种写法 @3 |选项式对象 vs setup 函数式
    核心三件套 @2 |state / getters / actions
    storeToRefs @3 |解构 state 必须经它，否则丢响应性
    模块拆分 @3 |按域拆 store，避免一个巨型 store
    插件与持久化 @3 |subscribe 或插件把状态写进 storage
    与 Vuex 的差异 @3 |无 mutations、无嵌套模块、TS 友好
    SSR 下的 store @4 |每次请求要新建实例，不能共享
  状态管理选型 @3
    局部状态优先 @2 |能在组件内解决就别上全局
    props 与 provide 的边界 @3 |一层透传用 props，跨多层用 provide
    什么时候需要全局 store @3 |跨路由共享、需要持久化、多组件写同一份数据
    状态归属判断 @3 |谁改谁持有，读的越多越该往上提
工程化与生态 @3
  Vite @2
    开发服务器与 ESM @3 |浏览器直接请求模块，按需编译
      无打包原理 @4 |no-bundle，启动不再等全量构建
      依赖预构建 @4 |把 CommonJS 依赖转成 ESM 并合并请求
    HMR @2 |热更新，保留组件状态
      HMR 的边界 @4 |模板/样式/脚本各自的替换精度不同
      样式热替换 @3 |改 CSS 不触发重渲染
    插件机制 @3 |Vite 插件与 Rollup 钩子
    环境变量 @2
      .env 文件 @2 |按模式加载 .env.development / .env.production
      import.meta.env @2 |只有 VITE_ 前缀会暴露给客户端
      模式与覆盖顺序 @3 |.env.local 优先级最高
    静态资源 @2
      public 与 assets 的差别 @3 |public 原样复制，assets 走哈希与引用分析
      URL 导入 @3 |new URL('...', import.meta.url) 处理动态路径
    开发代理 @3 |proxy 解决跨域，只影响开发期
    构建产物 @3
      代码分割 @3 |动态 import 决定 chunk 边界
      产物优化 @4 |压缩、tree-shaking、手动分包
      base 部署路径 @3 |子目录部署要同时配 router base
    Vue 插件 @2 |@vitejs/plugin-vue 处理 SFC
  工具链 @2
    Vue Devtools @2 |组件树、状态快照、事件、性能面板
    vue-tsc @3 |SFC 类型检查，tsc 读不懂模板
    ESLint 与 Prettier @2 |规则与格式分离
    单元测试 @3
      Vitest @3 |与 Vite 共用配置
      Vue Test Utils @3 |mount 与 shallowMount 的取舍
      测试组合函数 @3 |脱离组件测逻辑，最省事
    E2E 测试 @3 |Playwright 跑真实浏览器
    CI 构建 @3 |类型检查 + 单测 + 构建三步
  TypeScript @3
    SFC 里的类型 @3 |script setup lang="ts"
    defineProps 类型声明 @3 |基于类型的 props 推断
    defineEmits 类型声明 @3 |事件名与载荷都受约束
    ref 泛型 @2 |ref<Foo>(...)，不给泛型会推断成 null
    props 默认值与类型 @3 |withDefaults 与类型声明配合
    组件实例类型 @4 |ComponentPublicInstance 与模板 ref
    全局类型声明 @3 |env.d.ts 与 shims-vue.d.ts 的作用
  UI 生态 @2
    组件库选型 @2 |Element Plus / Naive UI / Ant Design Vue
    按需引入 @3 |体积、样式与打包方式
    主题定制 @3 |覆盖 CSS 变量而非改源码
    二次封装 @3 |把业务约定收敛在一层，避免各页面各写一套
  SSR 与 Nuxt @4
    SSR 解决的问题 @3 |首屏内容与 SEO
    Nuxt 3 @3 |约定式路由、自动导入、服务端渲染
    hydration 水合 @4 |客户端接管服务端 HTML，不一致会闪烁或报错
    SSR 兼容问题 @4 |window/document 只在客户端存在
底层原理 @4
  响应式实现 @4
    Proxy 拦截 @4 |get 里 collect，set 里 trigger
    依赖数据结构 @5 |target → key → dep 的三层映射
    effect 栈 @5 |嵌套 effect 时正确记录外层依赖
    触发派发流程 @5 |trigger 找到 dep，交给调度器
    递归响应式 @5 |深层对象在首次访问时才代理
    RefImpl 结构 @5 |get value / set value 与 dep 的关系
  虚拟 DOM @4
    VNode 字段 @4 |type / props / children / key / el
    patch 流程 @4 |按新旧 vnode 决定创建、更新、卸载
    diff 算法 @5 |同层比较，跨层只做替换不做移动
    最长递增子序列 @5 |Vue 3 用它把移动次数压到最少
    key 在 diff 中的作用 @4 |key 相同才认为是同一节点
    静态提升 @5 |hoistStatic，常量节点复用同一个 vnode
    PatchFlag @5 |编译期标记动态部分，diff 跳过静态
    Block Tree @5 |把动态节点收集成数组，只遍历动态部分
  编译器 @4
    模板编译三步 @4 |parse → transform → generate
    编译时优化 @4 |静态提升、patchFlag、事件缓存
    条件与循环的编译产物 @4 |v-if 编译成三元，v-for 编译成循环
    运行时与编译时分离 @5 |runtime 与 compiler 两个包
  渲染器 @5
    createRenderer @5 |平台无关的渲染器工厂
    节点操作接口 @5 |patchProp / insert / remove / createElement
    自定义渲染器 @5 |Canvas、小程序、原生端复用同一套 diff
  架构设计 @4
    渐进式的含义 @3 |可以只用一部分，也能整体接管视图
    包结构 @4 |runtime-dom / runtime-core / reactivity / compiler 的边界
    响应式与渲染解耦 @5 |两个独立模块，靠 effect 连接
    版本差异与迁移 @4 |Vue 2 到 3 的破坏性变更
      $set 与 $delete 不再需要 @4 |Proxy 能直接侦听新增与删除
      过滤器被移除 @4 |用方法或计算属性替代
      事件总线被移除 @4 |改用 mitt 或状态库

--- relations ---
ref 与 reactive > 响应式丢失的三种场景 : prereq
ref 与 reactive > toRefs 保住响应性 : prereq
toRefs 保住响应性 > storeToRefs : extends
v-for 的三种数据源 > v-for 的 key : prereq
v-for 的 key > key 用 index 的后果 : prereq
watch 与 watchEffect > onCleanup 清理副作用 : prereq
watch 与 watchEffect > watch 侦听不到的东西 : prereq
计算属性 > computed 与方法的差别 : prereq
provide 与 inject 基础 > 应用级 provide : extends
keep-alive > include 与 exclude : prereq
keep-alive > max 上限 : prereq
defineAsyncComponent > Suspense : prereq
Proxy 拦截 > 依赖数据结构 : prereq
patch 流程 > diff 算法 : prereq
diff 算法 > 最长递增子序列 : extends
PatchFlag > Block Tree : prereq
模板编译三步 > 编译时优化 : prereq
静态提升 > 编译时优化 : prereq
createRenderer > 节点操作接口 : prereq
HMR 的边界 > 样式热替换 : prereq
代码分割 > 路由级懒加载 : extends
响应式丢失的三种场景 ! 解构丢失响应性 : pitfall
无限循环侦听 ! 侦听器 : pitfall
key 用 index 的后果 ! 列表渲染 v-for : pitfall
钩子必须同步注册 ! 组合式钩子注册 : pitfall
v-show - 条件渲染 v-if : contrast
watch 与 watchEffect - 侦听器 : contrast
选项式生命周期 - 组合式钩子注册 : contrast
Pinia - 与 Vuex 的差异 : contrast
就地复用策略 - key 用 index 的后果 : contrast
代码分割 - 路由级懒加载 : contrast
props 解耦 - query 与 params 的差别 : relate
响应式基础 > Proxy 拦截 : prereq
computed 的缓存 - effect 栈 : relate
watch 与 watchEffect > 副作用与调度 : prereq
keep-alive > onActivated 与 onDeactivated : prereq
props 声明 > defineProps 类型声明 : prereq
v-model 的本质 > defineModel : extends
单文件组件结构 > 组件注册 : prereq
模板语法 > 模板编译三步 : prereq
SFC 里的类型 - vue-tsc : relate
HMR - 插件机制 : relate
Teleport ! hydration 水合 : pitfall
代码分割 - 无打包原理 : contrast
`;

/**
 * 归一成「一棵树」：上面那段是八棵并列的子树，这里补一个主干 Vue 挂上去，
 * 并把所有行整体缩一层。关系段落不能缩进，所以分开拼。
 */
const [TREE_PART, REL_PART] = RAW.split('--- relations ---')
const INDENTED = TREE_PART.split('\n')
  .map((line) => (line.trim() ? '  ' + line : line))
  .join('\n')
export const VUE_MAP_SRC = `Vue @1 |一个渐进式框架长成的树，从语法一路长到编译器\n${INDENTED}\n--- relations ---\n${REL_PART}`