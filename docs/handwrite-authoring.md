# 手写代码内容生产手册（v1）

> 本文件是 `content/handwrite/*.json` 的**唯一生产规范**。写题前先读一遍。
> 没有构建步骤、没有代码生成：json 丢进目录，应用重启（或窗口刷新）就在列表里。

## 0. 数据链路

```
content/handwrite/<id>.json      ← 人写这个
        │  src/main/services/handwrite.ts 每次调用现读（不缓存、无构建产物）
        ▼
筛选页卡片（IPC handwrite.list）
```

因为中间没有构建器，校验只发生在两处：

1. **读取时**：`tagsOf()` 只认两张映射表里的枚举。表里没有的值**原样露出 id**，
   不猜、不编近义词。看到卡片上出现 `xxx-yyy` 这样的原文，说明枚举漏登记了。
2. **验收时**：`node scripts/qa/r51-handwrite-filter.mjs`（改完必跑）。

## 1. 卡片契约

```json
{
  "id": "fe-reactivity-from-scratch",
  "version": 1,
  "domain": "fe",
  "title": "从零写一个响应式",
  "source": "Vue 3 响应式系统",
  "tagline": "手写代理拦截、依赖收集与更新调度，做出「改数据就自动更新视图」的最小内核。",
  "difficulty": 4,
  "stacks": ["vue", "js"],
  "topics": ["reactivity", "scheduler"],
  "levels": [{ "id": "lv1", "title": "让读写经过你的代码" }]
}
```

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `id` | 是 | 全局唯一，建议 `<domain>-<题目>-<变体>`；**文件名与 id 相同** |
| `domain` | 是 | `fe` / `be` / `cs` / `ai` / `eng`，决定顶部大类分栏 |
| `title` | 是 | 卡片标题，动词或是什么，≤10 字 |
| `source` | 是 | **这道题出自哪个系统**，如「Vue 3 响应式系统」。卡片上显示为「出自 …」 |
| `tagline` | 是 | 一句话说清要手写什么，≤40 字。**不是步骤清单** |
| `difficulty` | 是 | 1-5，见 §3 |
| `stacks` | 是 | 技术栈，≥1 个，取值见 §2.3 |
| `topics` | 是 | 主题，≥1 个，取值见 §2.4 |
| `levels` | 是 | 关卡大纲，至少 1 关；现在只用它数「共几关」 |
| `version` | 否 | 内容结构版本，当前写 1 |

`domain` 归属（决定列表分栏，与知识图谱同一套）：

| domain | 列表文案 | 适合的内容 |
| --- | --- | --- |
| `fe` | 前端 | JS 语言机制、浏览器、框架内核、构建 |
| `be` | 后端 | HTTP/服务端、数据库、缓存、分布式、并发 |
| `cs` | 公共基础 | 数据结构、算法、操作系统、网络 |
| `ai` | AI Agent | 推理循环、RAG、工具调用、评测 |
| `eng` | 工程难题 | 偏工程决策/排障、不适合写成代码关的题 |

## 2. 标签体系

这是本文件最要紧的一节。标签不是卡片上的装饰，是**以后做筛选、和知识图谱联动的主键**。
所以它必须是受控枚举，不能是作者临时想的词。

### 2.1 为什么是两个维度，不是四个标签

旧版卡片上写「Proxy 拦截与懒代理 / effect 与 dep / computed 惰性缓存 / job 队列」——
那是把知识图谱的**节点标题**截短，既不是分类，也没人看得懂，更没法拿来筛选。

现在每个标签只回答两个问题之一：

| 维度 | 字段 | 回答 | 卡片颜色 | 能筛出 |
| --- | --- | --- | --- | --- |
| **stack** | `stacks` | 这是**哪个技术**的题 | 紫 | 所有 Vue 题 / 所有 MySQL 题 |
| **topic** | `topics` | 考这个技术的**哪个主题** | 青 | 所有响应式题 / 所有调度题 |

一道题 = 1~2 个 stack + 1~3 个 topic。四个标签是**上限**，不是目标；能用一个说清就别写两个。

### 2.2 取值从哪来

**不新造枚举。** `stack` 和 `topic` 的字面量直接取自知识图谱节点
（`content/nodes/**/*.json`）上同名字段，一个字母都不能差：

```json
// content/nodes/fe/vue.json
{ "id": "fe.vue.reactivity", "title": "响应式原理", "domain": "fe",
  "stack": "vue", "topic": "reactivity" }
```

所以 `fe.vue.reactivity` 这个节点，对应手写题就该写 `"stacks": ["vue"]`、`"topics": ["reactivity"]`。
中文显示名登记在 `src/main/services/handwrite.ts` 的 `STACK_LABEL` / `TOPIC_LABEL` 两张表里。

### 2.3 stack 取值域（37 个）

| 字面量 | 显示 | 字面量 | 显示 |
| --- | --- | --- | --- |
| `ai` | AI | `algo` | 算法 |
| `be` | 后端 | `browser` | 浏览器 |
| `build` | 构建 | `css` | CSS |
| `data` | 数据处理 | `design` | 系统设计 |
| `devops` | 运维部署 | `eco` | 前端生态 |
| `electron` | Electron | `eval` | 评测 |
| `fe` | 前端 | `harness` | Agent 框架 |
| `html` | HTML | `java` | Java |
| `js` | JavaScript | `memory` | 记忆 |
| `micro` | 微服务 | `mq` | 消息队列 |
| `mysql` | MySQL | `net` | 网络 |
| `network` | 网络 | `node` | Node.js |
| `os` | 操作系统 | `perf` | 性能 |
| `python` | Python | `rag` | RAG |
| `redis` | Redis | `seceq` | 安全 |
| `serving` | 推理服务 | `spring` | Spring |
| `tools` | 工具调用 | `train` | 训练 |
| `ts` | TypeScript | `uniapp` | uni-app |
| `vue` | Vue | | |

### 2.4 topic 取值域（113 个）

| 字面量 | 显示 | 字面量 | 显示 |
| --- | --- | --- | --- |
| `advanced` | 进阶 | `agent-loop` | Agent 循环 |
| `agent-orchestration` | Agent 编排 | `ai-warstory` | AI 实战 |
| `aop` | AOP | `arch` | 架构 |
| `async` | 异步 | `auth` | 认证 |
| `basics` | 基础 | `be-warstory` | 后端实战 |
| `box` | 盒模型 | `bundle` | 打包 |
| `cache` | 缓存 | `capacity` | 容量估算 |
| `cases` | 案例 | `cicd` | CI/CD |
| `collection` | 集合 | `communication` | 通信 |
| `compile` | 编译 | `compiler` | 编译器 |
| `complexity` | 复杂度 | `composition` | 组合式 API |
| `concurrency` | 并发 | `concurrent` | 并发 |
| `core` | 核心 | `crypto` | 加密 |
| `data` | 数据 | `data-warstory` | 数据实战 |
| `desktop` | 桌面端 | `distributed-tx` | 分布式事务 |
| `dns` | DNS | `dns-overview` | DNS 概览 |
| `docker` | Docker | `dom` | DOM |
| `dsa` | 数据结构 | `ecosystem` | 生态 |
| `es6` | ES6 | `evaluation-qa` | 评估问答 |
| `events` | 事件 | `fe-warstory` | 前端实战 |
| `finetune-vs-rag` | 微调 vs RAG | `form` | 表单 |
| `foundation` | 基础 | `governance` | 治理 |
| `graph` | 图 | `http` | HTTP |
| `http-overview` | HTTP 概览 | `iac` | IaC |
| `index` | 索引 | `infer-serving` | 推理服务 |
| `io` | IO | `ioc` | IoC |
| `ipc` | IPC | `jdbc-type-mapping` | JDBC 类型映射 |
| `jvm` | JVM | `k8s` | K8s |
| `layout` | 布局 | `lifecycle` | 生命周期 |
| `limit` | 限流 | `linear` | 线性结构 |
| `linux` | Linux | `llm` | LLM |
| `loading` | 加载 | `log` | 日志 |
| `longlist` | 长列表 | `memory` | 内存 |
| `memory-skill` | 记忆与技能 | `metrics` | 指标 |
| `mini` | 小程序 | `module` | 模块化 |
| `mq-dedup` | 消息去重 | `mvc` | MVC |
| `mysql` | MySQL | `network` | 网络 |
| `observ` | 可观测 | `oop` | 面向对象 |
| `optimize` | 优化 | `paradigm` | 范式 |
| `perf` | 性能 | `persist` | 持久化 |
| `process` | 进程 | `react` | React |
| `reactivity` | 响应式 | `realtime` | 实时 |
| `reliability` | 可靠性 | `render` | 渲染 |
| `responsive` | 响应式布局 | `retrieval-pipeline` | 检索管线 |
| `router` | 路由 | `runtime` | 运行时 |
| `scheduler` | 调度 | `scope` | 作用域 |
| `sec-eng` | 安全工程 | `security` | 安全 |
| `sharding` | 分库分表 | `ship` | 交付 |
| `sort` | 排序 | `ssr` | SSR |
| `state` | 状态管理 | `storage` | 存储 |
| `styles` | 样式 | `sync` | 同步 |
| `tcpip` | TCP/IP | `tcpip-overview` | TCP/IP 概览 |
| `tool-calling` | 工具调用 | `toolchain` | 工具链 |
| `transaction` | 事务 | `transfer` | 传输 |
| `transport` | 传输层 | `tree` | 树 |
| `type-system` | 类型系统 | `v8` | V8 |
| `web` | Web | | |

> 两张表是**快照**。取值域以 `content/nodes` 为准；新增节点带来新值时，
> 同步在 `handwrite.ts` 补一行映射，并更新本文件。漂移检查见 §6。

### 2.5 与知识图谱的联动（这套枚举存在的理由）

字面量对齐之后，下面三件事都不需要额外建映射表：

1. **点标签 → 跳到图谱**：卡片上的 `vue` 就是图谱里 `stack: "vue"` 的原值，
   可以直接把用户送进 GraphView 的这些节点。不需要维护「显示名 → 节点 id」的反查表。
2. **按标签筛题**：`tags.filter(t => t.id === 'reactivity')` 就是「所有响应式手写题」；
   两级各自独立，组合起来就是「Vue 的响应式题」。
3. **反向推荐**：节点详情页可以问「哪些手写题覆盖了这个 `topic`」，同一条件。

**这就是为什么不允许写自由文本标签**：一旦作者写「Proxy 拦截与懒代理」，
上面三件事全部失效——它既不是 `stack` 也不是 `topic`，落到任何一维都只能靠模糊匹配。

### 2.6 加一个新标签的流程

1. 先去 `content/nodes` 确认这个 `stack` / `topic` 字面量**已经存在**（`grep '"topic": "xxx"'`）。
2. 在 `handwrite.ts` 对应的表里补一行 `字面量: '中文名'`。
   中文名控制在 8 个汉字以内（英文单词不受限，`JavaScript` 是正常长度）。
3. 更新本文件 §2.3 / §2.4。
4. 跑 §6 的漂移检查，再跑 r51。

**不要**为了让一道题看起来更具体，去造一个新词。宁可这道题只挂 `vue` + `reactivity` 两个标签。

## 3. 难度

枚举是既定的，全站共用（`src/renderer/src/lib/ui.ts`）：

```ts
export const DIFF_LABEL = ['', '送分', '常规', '中档', '较难', '压轴']
```

`difficulty` 写 1-5 的整数。**当前没有算法**，是人工标注——所以必须按锚点打分，
否则同一道题两个人打出来不一样：

| 档 | 名称 | 锚点 |
| --- | --- | --- |
| 1 | 送分 | 调一个 API、复述一个概念就能过 |
| 2 | 常规 | 照一个已知模式/算法写，无分支边界 |
| 3 | 中档 | 组合 2~3 个机制，有 1~2 处边界要处理 |
| 4 | 较难 | 要自己设计数据结构或执行时序，容易踩隐性坑 |
| 5 | 压轴 | 多机制协同，正确性与性能/一致性同时受约束 |

`4` 的含义是「要自己设计」，不是「看起来长」。关卡数不作为难度依据——
9 关的题也可能每关都很浅。

## 4. 简介怎么写

卡片上两行，各有各的职责，不许混：

```json
"source": "Vue 3 响应式系统",
"tagline": "手写代理拦截、依赖收集与更新调度，做出「改数据就自动更新视图」的最小内核。"
```

- `source`：**这道题出自哪个系统/规范**。读者靠它判断「我学这个有没有用」。
  写「Vue 3 响应式系统」，不写「前端」「JavaScript」——那太泛，等于没说。
- `tagline`：一句话说清**要手写什么**。动词开头，一个句子，句号结尾。

反例（上一版，已废弃）：

> 不给框架，只给一个空文件。一路手写出 reactive / effect / computed：读写被拦下来、依赖被记下来、更新被批量调度。

问题：三句流水账、把关卡步骤写进了简介、读者看完仍不知道这题最后要做出什么。

**禁止**在 `tagline` 里出现：具体步骤、关卡编号、「第几关」「几步」、
函数名罗列（`reactive / effect / computed`）。那些是 `levels` 和关卡页的事。

## 5. 关卡：一条链路上的几段

关卡不是「目录里的第几节」，是一条链路上的几段。所以每个 `level` 要能回答三件事：
这关写什么（`summary`）、对着图谱哪几节课（`nodes`）、要动手做几步（`steps`）。

```json
{
  "id": "lv2",
  "title": "把「谁在读」记下来",
  "summary": "建一张依赖表：读的时候把当前正在执行的 effect 记进集合，先只记录、不触发。",
  "nodes": ["fe.vue.reactivity.effect-dep"],
  "steps": ["建 Map<target, Map<key, Set<effect>>> 当依赖表", "准备一个全局的 activeEffect", "读的时候把 activeEffect 塞进对应集合"]
}
```

- `id` 从 `lv1` 起连续递增，**不要跳号**（进度表按 id 记）。
- `title` 写这一关**做到什么**，不写「第一关：Proxy」这种编号式标题——编号已经由序号表达。
- `summary` 一到两句，是这一关的动作；整题的「要做出什么」写在 `tagline`，不要在这里重复。
- 关卡内容（讲解、骨架、测试）**不在手写题的内容文件里**，而在它对应的项目闯关里
  （见下面 `project` 字段）。手写题这边只负责「地图」与「这一关做什么」的摘要。

### 5.0 `project`：关卡到底在哪跑

```json
{ "id": "fe-reactivity-from-scratch", "project": "mini-vue-reactivity" }
```

- 手写题的关卡**不自己实现判题**：编辑器、阶段校验、草稿、通关状态全部复用同一个项目闯关。
  两份「已完成」各记各的，是对用户最坏的体验——地图说过了，关卡页说没过。
- `levels[].id` 必须与那个项目的 `levels[].id` **同名**（`lv1`、`lv2`…）。
  查不到就退回「一关没过」，不拿序号硬凑一个完成态。
- 地图上的进度（`done`、`doneSteps`、`unlocked`、顶部 `n / m 关`）都从那边的
  `project_progress` 表读；`doneSteps` 是**通过过的校验阶段数**，和左栏那几条文案步骤
  不是一回事，所以界面上分开写「判题记录：已过 x / y 步」。
- 没有 `project` 的题：地图照样能看，但**不出现进关按钮**——不能进的入口不要画出来。

### 5.1 `nodes`：关卡挂到图谱的哪几节

关卡上**不另造标签**。`nodes` 里写知识图谱的节点 id（`content/nodes/*.json` 的 `id`），
一关 0~2 个：

- **标签唯一的作用是能跳。** 详情页点一下直接进 `/graph?node=<id>` 那一节。
  点不过去的标签，写得再整齐也只是九个没人认领的词——上一版自造过一套「环节」
  （拦截/追踪/触发…），看着有体系，图谱里却没有这些节点，整套删掉了。
- **允许重复。** 第 2~7 关确实都落在 `fe.vue.reactivity.effect-dep` 这一节里，写实的重复
  比编九个不同的近义词强。
- 节点 id 写错不会崩：服务端查不到就原样显示 id，看见 `fe.vue.xxx` 这种原文说明写错了。
- 整题的 `stacks`/`topics` 仍然按 §2 的枚举来，那是「这题练什么」，和关卡的 `nodes`
  「这关对着哪节课」是两件事，别混。

### 5.2 `steps`：这一关要动手的几步

- 3~5 条，每条一句话、以动词开头；写「你要敲的」，不是「这关讲什么」。
- 列在详情页左栏的情报里。`doneSteps` 由服务端给（还没有判题，现在恒 0），
  内容里**不要**写任何进度字段，也不要在前端假装完成到第几步。

### 5.3 详情页：一条路 + 一块情报（照这个做，别另起一套）

手写题的详情页是**一条走到头的路**，不是九张并排的卡片。左边是情报，右边是地图。
以下都是硬约束，摘自 `src/renderer/src/views/HandWriteDetailView.vue`：

1. **站牌不是卡片。** 一站 = 圆环（序号）+ 下方一行标题，别的都不放；
   要写什么、几步、对着哪节课，全在左栏。地图只回答「往哪走」。
2. **蛇形排，列数不写死。** 同行从左往右，换行后从右往左折回来；列数按「关卡数 + 宽度」
   算（`pickCols`），9 关 = 3×3。读法换了题也一样。
3. **相邻两站之间一条线，两端各留 26px（`ARR`）给圆环**，其余长度全给线。
   线从圆心出发、被圆环盖住中段，看着就是一根穿站而过的轨道。
   **量圆环的位置要把 ref 挂在 `.disc` 上，不能挂在 `.stop` 按钮上**——按钮还包着标题，
   中心比圆心低 25px，轨道会整条从圆环下方穿过去，箭头也跟着沉到标题上（踩过）。
4. **箭头单独画，压在两站正中，不用 SVG `marker-end`。** marker 默认按线宽缩放
   （5px 线 × 6.5 = 30px 的大三角）、位置贴终点、等于戳在下一站圆环上。
   现在每段算一个中点：同行为两圆心的横坐标中点、换行段在折返竖线的纵坐标中点，
   画 10px 的实心三角（`M -4.6 -4.9 L 6.2 0 L -4.6 4.9 Z`），按段状态取色。
   验证见 `scripts/qa/r56-handwrite-arrow.mjs`：端点偏差与箭头居中偏差都应 ≤1px。
5. **换行必须绕到列的外侧**（`turnX = 圆心 ± 列宽/2 + 16`，转角 Q 抹 R=20）。
   直接从圆心往下会从站牌标题上擦过去——这是这套布局最容易画错的地方。
6. **线跟着状态变**：走完的实线、当前的流动点线、没到的点状灰；
   走的段带一点发光。状态不用文字解释。
7. **当前站放大 1.1 并且有呼吸光环**；「正在看情报」的那一站再套一道 outline，两者别混。
8. **每个站牌固定两行标题的高度**（`.stop-t { height: calc(2 * 1.5 * 13.5px) }`），
   两栏在 grid 里都 `align-items: stretch`。否则标题一行/两行交替，行高跟着变，
   切关时整张地图上下跳——点站牌时最刺眼的就是这个抖动。
9. **地图上不写「怎么看这张图」。** 路和棋子自己说话；要补一段说明才看得懂，
   说明图没画对。左栏放的是真信息（这关的步骤、能点进图谱的节点），不是图例。
   **不画箭头**：线只连相邻两站，换行处只往外侧折一次，状态色已经说明先后；
   每段再加一个实心三角，只是多一个跟站牌抢注意力的东西。
10. **量坐标一律走 rAF 合并，宽度 0 时直接返回**（`measure` / `queue`）。
    ResizeObserver 里同步重排是死循环：实测能把整页卡死到连 CDP 的 evaluate 都不回话。
11. **进关是这一屏唯一的动作**，放在情报末尾（`enter` 按钮）；`Enter` 键等价于点它。
    - 按钮文案跟着真实状态：`进入第 N 关` / `接着写第 N 关 · 从第 x 步` / `回看第 N 关` /
      `先过第 N-1 关`（禁用）。
    - 跳的是对应项目的同一关：`/projects/<project>/<levelId>?from=handwrite&for=<题 id>`。
      `from`/`for` 让关卡页的返回键回到这张地图，文案也从「关卡情报」变成「关卡地图」。
    - 回到地图时**静默重读**一次详情（`load(true)`，不闪 loading）：刚过了一步，实线要往前走。
    - 窄屏（<1200）地图跑到下面时，左栏档案与情报排两列，否则进关按钮会被挤出首屏。

换行那段折线的几何（圆心坐标每次布局变化后量真实 DOM，不能用百分比硬算）：

```ts
const rowA = Math.floor(i / cols.value)
const dir  = rowA % 2 === 0 ? 1 : -1              // 这一行往哪边走
const outX = a.cx + dir * (colWidth() / 2 + 16)   // 绕到列外侧，避开站牌标题
```

### 5.4 进关第一屏（`prelude`）：先看它怎么坏，再动笔

关卡页**不直接从编辑器开始**。第一次进某一关，先给一屏「这一关为什么存在」：

1. 一段能跑却坏掉的代码（数据变了，界面没变）；
2. 同屏对照两个值 + 一句点破；
3. 两个问题，逼使用者先自己想，再看答案；
4. 一条「想过的每条路 + 它死在哪」的逼近链，最后一条才通向本关的做法；
5. 收口：所以这一关先写什么、后写什么。

内容写在 `content/projects-src/preludes/<project-id>.preludes.mjs`，按关卡 id 索引；
关卡上只接一行 `prelude: preludes.lvN,`（见 `mini-vue-reactivity.mjs`）。

- **不写进 `content/projects/*.json`。** 那是构建产物，直接改会在下次
  `node scripts/project-build.mjs` 时被覆盖（踩过：JSON 里有、源文件里没有，重建即丢）。
- **结构必须齐全**：`question` / `scene{code,view,note}` / `ask`(2 条) / `approach`(≥3 条) /
  `landing`，另可填 `route`（折叠标题里的那句话，不填会用中性说法）。
- **九屏要连成一条链**，不要各写各的：第 N 关的 `scene` 应该是「第 N-1 关的成果，
  在这个场景里不够用」，`approach` 的最后一条才落到本关这个零件上。
  这样读下来是一段因果，而不是九段孤立的介绍。
- **`scene.code` 不用列对齐的续行注释**（`pre` 里少一个空格就错位）。续行写成独立一句。
- 看过一次就不再拦（`localStorage` 记 `forge.hw.prelude.<project>.<level>`），
  台面底部「这一关为什么这么设计」随时能调回来。
- 现在只有**手写关卡页**渲染这一屏；项目闯关页把「我会怎么想」放在右栏折叠里
  （`ProjectLevelView.vue` 的 `.info-acc`），两条入口没有合并。

## 6. 校验

写完内容或改完映射表，跑这两条：

```bash
# 1) 标签校验：内容里的 stacks/topics 是否都在枚举内；映射表有没有漏登记
node scripts/qa/handwrite-tags.mjs

# 2) 卡片契约 + 全站覆盖（缺一个 L4 考点即非零退出；写单题可加 --file= --allow-gap）
node scripts/qa/handwrite-coverage.mjs

# 3) 列表页验收（改完必跑；计数从 IPC 数据推，不再写死题数）
node scripts/qa/r51-handwrite-filter.mjs

# 4) 全量补题后的界面验收：列表 + 工作台 + 项目闯关重定向
node scripts/qa/r110-handwrite-coverage-ui.mjs
```

> 旧关卡模式（地图/通电台/prelude）随「项目闯关」暂时下线：
> `r56-handwrite-arrow.mjs`、`r57-handwrite-enter.mjs`、`r77-preludes.mjs`
> 针对的是 `/handwrite/:id/map` 那条旧入口，现在列表卡片直接进工作台，
> 这三条暂停执行（等旧关卡模式恢复或整套替换时再跑），别拿它们当验收门禁。

第 1 条会报两类问题，严重性不同：

- `✗ … 不在图谱枚举里`：**错误**，非零退出。要么改内容的取值，要么按 §2.6 补登记。
- `! stack/topic 未登记中文名`：警告，不阻塞。卡片会露出原始字面量（比如显示 `web` 而不是「Web」），
  不影响筛选，顺手补一行即可。

## 7. 已知不一致（不要假装统一）

**项目闯关（`content/projects-src/*.mjs`）的 `stack` 是自由文本中文**，
如 `['Vue3', 'Pinia', 'Tauri/Tailwind', 'SRE']`，34 个项目各写各的，与本文档的枚举**不同源**。
所以现在全站只有「手写代码」这一页的标签可以拿来做筛选。

要不要把项目闯关也收敛到同一套 `stack`/`topic` 枚举，是要单独决定的事：
动了就得重写 34 个文件的标签，并同步 `docs/project-authoring.md`。
在那之前，**新写的手写题仍然只用手写题这套枚举**，不要为了和项目闯关对齐而写自由文本。

## 8. 新题 checklist

- [ ] 文件名 = `id`，`domain`/`title`/`source`/`tagline`/`difficulty`/`stacks`/`topics`/`levels` 齐全
- [ ] `stacks`、`topics` 每个值都能在 §2.3 / §2.4 里查到（不是自己造的）
- [ ] `source` 写的是具体系统，不是「前端」「JavaScript」
- [ ] `tagline` 一句话、无步骤、无函数名罗列、≤40 字
- [ ] `difficulty` 按 §3 锚点打，能说出打这一档的理由
- [ ] `levels` 的 id 连续，title 写做到什么
- [ ] 每关都有 `summary`、`steps`；`nodes` 里写的是真实存在的图谱节点 id（§5.1）
- [ ] 每一关在 `preludes/*.preludes.mjs` 里都有第一屏，且第 N 关的坏场景用的是第 N-1 关的成果（§5.4）
- [ ] `steps` 3~5 条、都以动词开头；内容里没有任何进度字段
- [ ] `node scripts/qa/handwrite-tags.mjs` 通过（§6 第 1 条）
- [ ] `node scripts/qa/r51-handwrite-filter.mjs` 通过

## 9. v3 工作台契约与覆盖率目标（2026-11-22 起）

卡片点进去现在直接进**工作台**（`/handwrite/:id`），不再进关卡地图。这一版有三条新硬约束：

1. **`coach` 必填**。没有 `coach.entry` 的题，卡片点进去只会看到「这道题还没有配工作台契约」。
   `entry / signature / brief / goal / start` 四项缺一不可；`goal` 是 bot 生成判分场景的唯一依据
   （见 `src/main/ai/coach.ts` 的系统提示），写虚了题就没法判。
2. **题必须能在纯 `node:vm` 沙箱里跑**：没有 DOM / fetch / require / process / 定时器；
   时间与随机由参数注入。浏览器、Electron、后端机制一律用普通对象模拟，或写成「机制模拟器」。
3. **覆盖率目标**：知识图谱每个 `level=4` 考点，至少要被一道手写题的一个 `levels[].nodes` 引用。
   校验命令：

```bash
node scripts/qa/handwrite-coverage.mjs              # 全站：字段 + 契约 + 覆盖，缺覆盖非零退出
node scripts/qa/handwrite-coverage.mjs --file=x.json --allow-gap   # 写单题时自检
```

批量生产规范见 `docs/handwrite-batch-plan.md`；本轮补了哪些图谱缺口、为什么这么补，
见 `docs/handwrite-coverage-audit.md`。§5.0 的 `project` 字段在这一版不再是必需：
工作台不经过项目闯关，`project` 只保留给旧关卡地图（项目闯关已暂时下线）。
