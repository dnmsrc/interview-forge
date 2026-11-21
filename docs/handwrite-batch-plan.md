# 手写代码 · 批量补题规范（v3，覆盖率目标）

> 这一轮的目标不是「再加几道题」，而是**知识图谱里每个 L4 考点都至少被一道手写题挂到**。
> 读这篇之前先读 `docs/handwrite-authoring.md`（字段与设计语言的来历），这一篇只写
> **批量生产时必须守住的硬约束**，以及为什么这么定。

## 0. 先看两份成品，照抄它们的密度与口气

- `content/handwrite/fe-virtual-list.json`（前端性能 · 3 关）
- `content/handwrite/cs-rate-limiter.json`（系统设计 · 3 关）

这两道是模板：卡片字段怎么填、coach 写多细、levels 怎么挂考点、steps 怎么写，全在里面。
写新题前先把它们完整读一遍。不要只看字段名就动手。

## 1. 每道题是什么

**一道题 = 一个「能跑起来的小内核」**，不是一组概念问答。

用户在工作台里从空白文件开始写，写完按运行；bot 会照 `coach.goal` 生成一段场景脚本，
在同一台沙箱里调用他的入口函数，用 `same / ok / notSame / throws` 断言结果。
所以一道题必须满足：

1. 有一个（最多三个）明确的入口函数，名字、参数、返回值都能从 `coach.signature` 看出来；
2. 输入是普通 JS 值（数字、字符串、数组、对象），输出能被深比较或断言；
3. `coach.goal` 把「什么算写对了」写成**可验证的行为**，而不是「理解 XX 原理」。

反例（不要写这种题）：

- 「手写一个 Vue」——太大，一关做不完，判不了；
- 「实现 Webpack 的全部功能」——同上；
- 「说说 MVCC 是什么」——这是题库的简答题，不是手写题；
- 「实现一个完整浏览器」——判不了，也没有边界。

正例的切法：把一章拆成 2~4 关，每关只落一条机制。例如「Vue 编译器」一章 =
词法切分 → AST 结构 → 代码生成 → 静态提升标记。

## 2. 执行环境（写题前必须知道）

沙箱是 `node:vm` 的一个干净上下文，用户代码和场景脚本都跑在里面：

- **可用**：JS 语言本身（`Object/Array/Map/Set/String/Number/Math/JSON/Promise/Date`、
  `class`、`Proxy`、`Reflect`、`Symbol`、生成器等）、`console.log`、`check`、`ok`、`same`、
  `notSame`、`throws`；
- **不可用**：`window` / `document` / `localStorage` / `fetch` / `XMLHttpRequest` /
  `require` / `import` / `process` / `fs` / `setTimeout` / `setInterval` / 任何 Node API。

因此：

- 浏览器对象一律用**普通对象模拟**：DOM 节点写成 `{ type: 'div', props: {}, children: [] }`，
  事件写成 `{ type: 'click', target: id }`，请求/响应写成普通对象。
- **时间与随机一律由参数注入**：需要「现在几点」就收一个 `now` 参数，不许在实现里读
  `Date.now()`；需要随机就收一个 `seed` 或 `random` 函数。否则断言不可复现。
- 需要并发/异步的题可以用 `Promise` 与 `async`，但不要依赖真实计时器。
- 语言机制题（Java/Python 侧）用 **JS 复现机制**：题干与 `goal` 里写明「用 JS 复现这套机制，
  重点在行为，不在语法」。例如「手写 ThreadLocal」= 一个按执行上下文隔离值的容器；
  「手写 GIL 调度」= 按时间片轮转的调度器。

## 3. 文件与字段

文件放 `content/handwrite/<id>.json`，**文件名必须等于 id**。id 由题单指定，不要自己起。

```json
{
  "id": "fe-vue-compiler",
  "version": 3,
  "domain": "fe",
  "title": "手写模板编译器",
  "source": "Vue 3 模板编译（tokenizer → AST → render）",
  "tagline": "把一段模板字符串变成可执行的渲染函数：切词、建树、生成代码都由你写。",
  "difficulty": 4,
  "stacks": ["vue"],
  "topics": ["compiler", "runtime"],
  "coach": {
    "entry": "compile",
    "signature": "compile(template)",
    "brief": "写一个最小模板编译器：模板字符串进来，渲染函数出来。",
    "goal": "……（见第 4 节）",
    "start": "function compile(template) {\n  // ……空壳 + 引导\n}\n"
  },
  "levels": [
    { "id": "lv1", "title": "先切词", "short": "切词", "summary": "……", "nodes": ["fe.vue.compiler.ast-pipeline"], "steps": ["……", "……", "……"] }
  ]
}
```

字段规则：

| 字段 | 规则 |
| --- | --- |
| `id` | 题单给定；小写字母数字连字符；全站唯一 |
| `version` | 固定 `3` |
| `domain` | `fe` / `be` / `cs` / `ai` / `eng`，与章节一致 |
| `title` | ≤10 字，写「手写什么」，不写编号 |
| `source` | 具体系统/规范，如「Vue 3 响应式系统」「MySQL InnoDB 事务」；不写「前端」「Java」这种大词 |
| `tagline` | 一句话 ≤40 字，写清要做出什么；不写步骤、不写关卡号、不罗列函数名 |
| `difficulty` | 1-5，按 `docs/handwrite-authoring.md` §3 的锚点 |
| `stacks` | 1-2 个，**必须**取自该章节点的 `stack`（题单里已给） |
| `topics` | 1-3 个，**必须**取自该章节点的 `topic`（题单里已给） |
| `coach` | 必填，见第 4 节 |
| `levels` | 2~4 关（最多 5）；id 连续 `lv1`、`lv2`… |

**不要**加 `project` 字段：这一轮不接项目判题，关卡进度由工作台自己管。

## 4. `coach`：这是判分的依据，写不细题就没法用

```json
"coach": {
  "entry": "创建函数名",
  "signature": "createX(cfg) · helper(args)",
  "brief": "一句话任务，10~40 字",
  "goal": "验收标准，见下",
  "start": "编辑器初始空壳"
}
```

### 4.1 `entry` / `signature`

- `entry` 是主入口，必须是合法 JS 标识符，且必须出现在 `signature` 里；
- 一道题可以有两个入口（如限流器 + 熔断器），用 `·` 分隔；超过三个就别拆题；
- `signature` 要写全参数，让人不看题干也知道怎么调：`deepClone(value)`、`createLimiter(cfg)`。

### 4.2 `brief`

一句话说清「写完能得到什么效果」。不写步骤，不写「学会」。

### 4.3 `goal`（最要紧，60~400 字，建议 150~300 字）

bot 只能看到 `brief / goal / signature / 用户代码 / 上一次运行结果`。它照着 `goal`
生成场景脚本。所以 **`goal` 每写模糊一句，判分就模糊一分**。写法：

1. 逐条列出可验证的行为，编号或分号分隔；
2. 每条写成「输入 → 期望输出」的形式，给出至少一个具体样例值；
3. 边界条件单独写：空数组、null、越界、重复值、首尾项、相同输入第二次调用；
4. 覆盖本章**每个 L4 考点**的核心行为（下面第 6 节会机检「挂没挂」，但行为覆盖靠你写）；
5. 不写实现思路，不写「用 Map 存」「用双指针」——那是答案。

示例（虚拟列表题的真实 goal 片段）：

> getRange(scrollTop)：返回 { start, end, offsetY }……scrollTop 为 0 时 start 必须是 0；
> 滚到最底部时 end 必须是 itemCount-1；视口恰好从某项顶部开始时，start 必须正好是那一项。

### 4.4 `start`

编辑器初始内容：**只有空壳与引导注释，没有实现**。

- 必须包含全部入口函数（函数声明形式），函数体留空；
- 注释只写「先想什么」，不写「怎么做」；
- ≤900 字符；超过编辑器一打开就满屏。

## 5. `levels`：关卡 = 这条链路的一段

- 2~4 关，`id` 从 `lv1` 连续；
- `title` ≤10 字，写「这一关做到什么」，不写「第一关：XX」；
- `summary` 1~2 句，写这一关的动作；
- `nodes` 1~2 个，**只能是本章的 L4**（题单里给了 id 与标题）；本章每个 L4 至少出现一次；
  多个关卡挂同一个考点是允许的（机制本来就在一关里重复出现），不要为了错开硬造考点；
- `steps` 3~4 条，动词开头，写「要敲什么」，不写「这关讲什么」；允许 2 条，但不要超过 5 条。

## 6. 覆盖机检（写完必跑）

```bash
node scripts/qa/handwrite-coverage.mjs --file=<id>.json --allow-gap
```

它检查：文件名=id、字段齐全、domain/difficulty 合法、stack/topic 在图谱枚举内、coach 四项齐全、
`start` 含入口、levels id 连续、每关 nodes 都是真实 L4。报错必须清零。
写完全部题后再跑一次无参数的（会报全站覆盖缺口并给出缺失清单）。

## 7. 质量红线（出现即返工）

1. **不是可运行题**：goal 里全是「理解 / 掌握 / 说出」，没有任何可断言行为；
2. **依赖沙箱外 API**：window / document / fetch / require / process / setTimeout / Date.now 读时间；
3. **goal 泄漏实现**：写出「用 Map 维护」「先排序再双指针」这类解法；
4. **start 给了实现**，或者没有入口函数壳；
5. **levels 没挂满本章 L4**，或挂了不存在的节点 id；
6. **tagline 写成步骤清单**或罗列函数名；
7. **title 重复**（两章撞同一个中文标题时，用更具体的说法区分）；
8. **tags 用自由文本**（`stacks/topics` 只能是枚举原值）；
9. 改 `src/` 任何代码、改别人负责的文件。

## 8. 交付物

每个批次交：`content/handwrite/<id>.json` × N（题单里的全部章节，一章不少），
外加一份简短报告：文件清单、每题覆盖的 L4、自检命令输出结论。不要交 markdown 文档、
不要改 `docs/`、不要动 `src/`。