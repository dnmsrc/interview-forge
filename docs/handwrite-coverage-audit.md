# 手写代码覆盖率审计与图谱补缺（2026-11-22）

> 目的：回答「手写代码是否覆盖了知识图谱的全部知识点」，以及「图谱本身是否装下了
> 前端 / 后端 / AI Agent / 公共基础 / 工程难题的主流框架与知识点」。
> 结论先行：**图谱补了 9 个章、43 个考点；手写题按「一章一题」补齐，覆盖全部 L4 考点。**

## 1. 审计口径

- **覆盖单位 = L4 考点**（`content/nodes/**/*.json` 里 `level: 4` 的节点）。
  L3 是章节，L4 才是题库与手写题的挂载点；一个 L4 至少被一道手写题的一个 `level.nodes` 引用，
  才算「这个知识点有可以动手写的东西」。
- 手写题的覆盖不靠选择题兜底。题库（`content/questions/**`，997 题）是「说得清」，
  手写题是「写得出」，两者不互相替代。
- 所有手写题都在工作台里跑：入口是纯函数，判分是 bot 照 `coach.goal` 生成的场景脚本
  （`same / ok / notSame / throws` 断言）。因此**纯概念、纯选型、纯运维配置**也必须
  落到一个可运行的行为上，否则不算覆盖。

## 2. 审计时发现的图谱缺口（已补）

补之前：L3 章 116 个（其中 2 个只有 L4、没有 L3 实体）、L4 考点 288 个。逐域对照后缺这些：

### 前端
| 缺口 | 处理 |
| --- | --- |
| React 只有 1 个 L4（机制速览），Hooks/Fiber/状态管理/渲染优化全缺 | `fe.eco.react` 下补 4 个 L4：hooks、fiber、state、perf |
| Next/Nuxt 只有 1 个 L4（框架矩阵），App Router/RSC 与缓存语义没拆开 | `fe.eco.ssr` 下补 2 个 L4：app-router、cache |
| CSS 没有动画章（transition/keyframes/transform 合成层是高频考点） | 新章 `fe.css.animation`（2 个 L4） |
| 除 Vue/React 外的框架（Svelte/Solid/Angular）没有对照点 | 新章 `fe.eco.others`（1 个 L4） |
| `fe.browser.worker`、`fe.electron.ipc` 只有 L4、没有 L3 实体 | 补 2 个 L3 节点，并统一 `worker` 主题 |

### 后端
| 缺口 | 处理 |
| --- | --- |
| MyBatis/ORM 映射完全没有（主流 Java 数据访问层） | 新章 `be.mybatis.core`（3 个 L4：mapper、dynamic-sql、cache-page） |
| Node 只有运行时，没有 Web 框架（Express/Koa/NestJS） | 新章 `be.node.framework`（3 个 L4：middleware、nest；`be.node.runtime.cluster-bff` 保留 BFF） |
| 「服务端」没有独立章：HTTP 服务端模型、Nginx 反向代理、连接池、接口协议散落各处 | 新章 `be.server.core`（4 个 L4） |
| Spring 缺统一返回/参数校验/全局异常、启动流程与条件装配 | `be.spring.mvc` 下补 2 个 L4：advice、boot-startup |
| Redis 缺 Lua/事务、Pub/Sub 与 Stream | `be.redis.data` 下补 2 个 L4：lua-transaction、pubsub |
| MQ 只有 Kafka/RabbitMQ | `be.mq.arch` 下补 1 个 L4：rocketmq |
| Java 缺 Lambda/Stream/Optional、缺 GC 调优 | `be.java.core` 补 1 个 L4（stream）、`be.java.jvm` 补 1 个 L4（tuning） |
| Python 缺 ORM/Django 查询、缺 Celery 异步任务 | `be.python.web` 补 2 个 L4：orm、task |

### 公共基础
| 缺口 | 处理 |
| --- | --- |
| **设计模式整块缺失**（面试必考，且是框架源码的阅读语言） | 新章 `cs.pattern.core`（3 个 L4：创建型/结构型/行为型） |
| 缺数据库系统原理（关系模型/范式、查询优化器、存储引擎） | 新章 `cs.db.core`（3 个 L4） |
| 缺编译原理基础（词法/语法/AST/优化；Vue 编译器、Babel 的底座） | 新章 `cs.compiler.core`（2 个 L4） |

### AI Agent
| 缺口 | 处理 |
| --- | --- |
| 缺提示词与上下文工程、Prompt 注入（应用层高频） | 新章 `ai.prompt.core`（2 个 L4：patterns、injection） |

### 工程难题
| 缺口 | 处理 |
| --- | --- |
| 只有 9 个战例，缺慢 SQL、CPU 100%/OOM、连接池耗尽、消息积压、分布式锁失效、幻觉门禁 | `eng.warstory.*` 补 5 个 L4（be 3 个、data 2 个、ai 1 个） |

补之后：**L2 2 个（规划层）、L3 125 个、L4 331 个**（`node scripts/validate.mjs <domain>` 五域全部通过）。

## 3. 手写题的生产口径

- **一章一题**：一个 L3 章节至少一道手写题，题目的 `levels[].nodes` 覆盖该章全部 L4。
- 单题 2~5 关；L4 超过 5 个的章拆成两题（`be.java.dsa`、`fe.js.dsa`）。
- 题目标签 `stacks/topics` 只能取该章节点上的原值（受控枚举，新增值同步登记在
  `src/shared/tag-labels.ts`）。
- 判分环境是纯 `node:vm`：没有 DOM/Node API，时间/随机一律参数注入，浏览器对象用普通对象模拟。
- 校验：`node scripts/qa/handwrite-coverage.mjs`
  （字段、coach 契约、关卡连续性、节点引用、全站 L4 覆盖，缺覆盖即非零退出）。

## 4. 「为什么这些知识点能写成代码题」

几个最容易被认为「写不了代码」的例子，实际落点：

| 考点 | 代码题的落点 |
| --- | --- |
| JVM GC 调优 | 写一个分代回收模拟器（分配/晋升/回收 + 停顿统计），再按给定日志判断该调什么 |
| 设计模式 | 每个模式写成最小实现 + 用一段真实代码判断用了哪个模式/是否该用 |
| 容量估算 | 写成 `estimate(qps, payload, retention)` 的纯函数并给结果；方法论落成选型函数 |
| K8s 调度/探针 | 写一个调度器模拟（节点资源、亲和性）与探针状态机 |
| 分布式锁失效 | 写「锁 + 续期 + fencing token」的模拟，断言超卖是否发生 |
| 工程战例 | 写故障注入器 + 检测/止血函数，把复盘结论变成可运行的判定 |
| Prompt 注入 | 写输入隔离与工具白名单校验器，断言注入串不会触发高危工具 |

## 5. 仍未覆盖、也不打算用手写题覆盖的

- **纯记忆型事实**（版本号、命令参数、配置项名称）：这些在题库里，写代码题只会变成抄写。
- **需要真实环境的操作**（Docker/K8s 集群、MySQL 主从搭建、证书签发）：
  手写题只模拟机制，真实演练属于项目/实验环境。
- **主观取舍题**（技术选型答辩、故障复盘的表达）：题库 essay 题承担。

这三类在图上都有节点，且都由题库覆盖；**手写题覆盖率的分母是 L4 考点，
不是所有题型**，这一点不要混着说。