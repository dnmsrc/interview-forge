/**
 * 手写代码：内容侧只做两件事——把 content/handwrite/*.json 变成筛选页的卡片，
 * 以及把某道题的关卡摊开给详情页铺地图。
 *
 * 为什么也放主进程读文件（而不是在视图里写一份 TS 常量）：
 * 加一道手写题应该只是往目录丢一个 json，重启就在列表里，不用改代码、不用重新打包。
 *
 * 标签是受控枚举，两个维度：
 *   stack —— 这道题属于哪个技术（vue / js / mysql …），回答「我要练什么」
 *   topic —— 这道题考这个技术的哪个主题（reactivity / scheduler …），回答「考哪一块」
 * 字面量与知识图谱节点上的 stack / topic 字段完全一致，所以以后点标签能直接跳到图谱节点。
 * 中文名只登记在这两张表里；没登记的就露出原始 id 让人来补，绝不每道题现编一个近义词
 * —— 那正是上一版「Proxy 拦截与懒代理」这种没人看得懂的标签的由来。
 *
 * 关卡的标签不再另造一套：每关直接挂图谱节点 id（levels[].nodes）。
 * 之前试过自造「环节」（拦截/追踪/触发…），看着整齐，但那是凭空长出来的词——
 * 图谱里没有这些节点，点了也跳不过去，等于给界面贴了九个没人认领的标签。
 * 现在一关挂 0~2 个真实节点，点一下进图谱那一节；几关共用同一个节点是事实，不刻意错开。
 *
 * 关卡现在有 title / summary / nodes / steps，够画一张有信息的地图；
 * 判题与进度表还没有，所以 done 与 doneSteps 恒为 0 / false——这是真实状态，不是占位假数。
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { all, contentRoot } from '../db'
import { STACK_LABEL, TOPIC_LABEL } from '../../shared/tag-labels'
import { projectDetail } from './project'
import type { CoachProfile, HandWriteCard, HandWriteDetail, HandWriteLevel, HandWriteNodeRef, HandWriteTag } from '../../shared/api'

interface HandWriteLevelFile {
  id: string
  title: string
  /** 两个字的动作名（拦截 / 记账 / 唤醒 …），链路轨道用它定位「这一段」 */
  short?: string
  /** 这关写什么、在整条链路里起什么作用 */
  summary?: string
  /** 这关对着图谱里的哪几节课：nodes 表里的节点 id */
  nodes?: string[]
  /** 这关要动手做的几步；情报面板里列出来 */
  steps?: string[]
  stacks?: string[]
  topics?: string[]
}

interface HandWriteFile {
  id: string; version?: number
  /** 大类：fe/be/cs/ai/eng，与知识图谱 domain 同一套 */
  domain?: string
  title: string
  /** 实现出自哪里，如「Vue 3 响应式系统」。卡片上以「出自 …」单独一行 */
  source?: string
  /** 一句话说清要手写什么。不写步骤流水账 */
  tagline?: string
  /** 难度 1-5，对应前端的 DIFF_LABEL */
  difficulty?: number
  /** 技术栈，必须是知识图谱 stack 里的字面量：vue / js / mysql … */
  stacks?: string[]
  /** 主题，必须是知识图谱 topic 里的字面量：reactivity / scheduler … */
  topics?: string[]
  /**
   * 这道题要求的运行环境。环境由内容作者声明，不由「代码里出现了什么」去猜——
   * 猜出来的那条路会把「手写 HTML 扫描器」这类题变成「调 DOMParser 一行搞定」。
   * - 'node'：只跑纯 JS，没有 DOM。答案里出现 DOMParser / document 就是错，不是环境缺；
   * - 'browser'：直接放进真实 Chromium 跑（代码本来就该操作 DOM 的题）；
   * - 省略：沿用旧行为——纯 JS 先跑，命中缺 DOM 再自动切浏览器。
   */
  runtime?: 'node' | 'browser'
  /** 关卡清单：每关有自己的「写什么」和「考哪些点」 */
  levels?: HandWriteLevelFile[]
  /**
   * 这道题的关卡实际跑在哪个项目闯关里（content/projects 的 id）。
   * 关卡 id 必须与那个项目的 level id 同名（lv1、lv2…），进度才是真的：
   * 判题内核、阶段进度、草稿都在项目那边，这里不再造第二套，免得两份「已完成」各说各话。
   */
  project?: string
  /**
   * 工作台（老程序员陪练）的题目契约。只登记三件事：要交付的函数叫什么、
   * 一句话任务、写完的标准。关卡那套 title/summary/steps 在这里用不上——
   * 陪练模式下界面不摆步骤，路线是教练临时给的。
   *
   * 不写这段的题进不了工作台（列表卡片点进去会退回归档的关卡地图），
   * 这是刻意的：契约不全，AI 给的场景脚本和用户函数对不上名。
   */
  coach?: {
    /** 入口函数名，AI 的场景脚本按它调用 */
    entry: string
    /** 完整签名（可以有多个函数，用 · 分隔） */
    signature?: string
    /** 一句话任务：要达成什么效果 */
    brief?: string
    /** 写完的标准：要覆盖到哪些能力。只给 AI 看，界面不显示 */
    goal?: string
    /** 进页面时编辑器里的空壳 */
    start?: string
  }
}

function handwriteDir() { return join(contentRoot(), 'handwrite') }

/**
 * 标签组装：先把栈排完，再排主题——卡片上同颜色的相邻，扫起来是一组。
 * 内容是作者写的，可能把同一维度写重，这里按 id 去重一次。
 * 整题与单关共用它：两处的标签必须长得一模一样，否则「这关考响应式」和
 * 「这题考响应式」在页面上会是两个颜色。
 */
function tagsOf(src: { stacks?: string[]; topics?: string[] }): HandWriteTag[] {
  const out: HandWriteTag[] = []
  const seen = new Set<string>()
  const push = (kind: HandWriteTag['kind'], ids: string[] | undefined, table: Record<string, string>) => {
    for (const raw of ids ?? []) {
      const id = String(raw)
      if (!id || seen.has(id)) continue
      seen.add(id)
      out.push({ id, label: table[id] ?? id, kind })
    }
  }
  push('stack', src.stacks, STACK_LABEL)
  push('topic', src.topics, TOPIC_LABEL)
  return out
}

function loadAll(): HandWriteFile[] {
  const dir = handwriteDir()
  if (!existsSync(dir)) return []
  const out: HandWriteFile[] = []
  for (const file of readdirSync(dir)) {
    if (!file.endsWith('.json')) continue
    try {
      const f = JSON.parse(readFileSync(join(dir, file), 'utf8')) as HandWriteFile
      if (f?.id && f?.title) out.push(f)
    } catch (e: any) {
      console.error(`[handwrite] 解析 ${file} 失败：${e?.message ?? e}`)
    }
  }
  return out.sort((a, b) => a.id.localeCompare(b.id))
}

/** 领域顺序与知识图谱一致：前端 → 后端 → 公共基础 → AI → 工程 */
const DOMAIN_ORDER = ['fe', 'be', 'cs', 'ai', 'eng']

/**
 * 内容文件 → 卡片。列表和详情共用同一个换算，免得两处说法不一致。
 * 关卡相关字段（levelCount / doneCount / started / finished）保留给旧的关卡视图与详情页，
 * 筛选页已经不再拿它们算进度——一道题就是一个工作台，量的是用时与「写没写成」。
 */
function cardOf(f: HandWriteFile, doneCount = 0, sess?: { elapsed_ms?: number; passed_at?: string | null }): HandWriteCard {
  const levelCount = Array.isArray(f.levels) ? f.levels.length : 0
  return {
    id: f.id,
    domain: f.domain ?? '',
    title: f.title,
    source: f.source ?? '',
    tagline: f.tagline ?? '',
    difficulty: Number(f.difficulty) || 3,
    levelCount,
    doneCount,
    tags: tagsOf(f),
    started: doneCount > 0,
    finished: levelCount > 0 && doneCount === levelCount,
    elapsedMs: Math.max(0, Number(sess?.elapsed_ms ?? 0) || 0),
    passedAt: sess?.passed_at ? String(sess.passed_at) : null
  }
}

/** 这道题在工作台里留下的记录：累计用时、第一次写成的时间。没有会话行就是没碰过 */
function sessionOf(id: string): { elapsed_ms?: number; passed_at?: string | null } | undefined {
  try {
    return all<{ elapsed_ms?: number; passed_at?: string | null }>('SELECT elapsed_ms, passed_at FROM handwrite_session WHERE handwrite_id=?', [id])[0]
  } catch {
    // 老库还没跑迁移时列不存在：卡片退化成「没用时」，不能因此整页打不开
    return undefined
  }
}

/**
 * 这道题的进度：内容里写了 project 就去读那个项目的详情。
 * 项目内容坏了、文件被挪走，不能让整页打不开——退回「一关没过」，并留一条日志。
 */
function progressOf(f: HandWriteFile) {
  if (!f.project) return null
  try {
    return projectDetail(f.project)
  } catch (e: any) {
    console.error(`[handwrite] 读项目进度 ${f.project} 失败：${e?.message ?? e}`)
    return null
  }
}

export function handwriteList(): HandWriteCard[] {
  const rows = loadAll().map((f) => cardOf(f, progressOf(f)?.doneCount ?? 0, sessionOf(f.id)))
  // 已知大类按固定顺序在前，没填 domain 的归到后面：每次打开位置都不变，才找得到
  const rank = (d: string) => {
    const i = DOMAIN_ORDER.indexOf(d)
    return i < 0 ? DOMAIN_ORDER.length : i
  }
  return rows.sort((a, b) => rank(a.domain) - rank(b.domain) || a.id.localeCompare(b.id))
}

/**
 * 一道题的详情：整题信息 + 关卡清单。
 * 题目不存在返回 null（前端渲染「这道题找不到」），不抛异常——路由里的 id 可能来自旧链接。
 */
export function handwriteDetail(id: string): HandWriteDetail | null {
  const f = loadAll().find((x) => x.id === id)
  if (!f) return null
  const nodeTitle = nodeTitles()
  // 项目进度按关卡 id 对齐（内容里的关卡 id 必须与项目 lv1/lv2… 同名，否则这里查不到，
  // 地图会诚实地退回「一关没过」，而不是拿序号硬凑一个完成态）
  const prog = progressOf(f)
  const byId = new Map((prog?.levels ?? []).map((l) => [l.id, l]))
  const levels: HandWriteLevel[] = (f.levels ?? []).map((l, i) => {
    const lid = String(l.id ?? `lv${i + 1}`)
    const ids = (Array.isArray(l.nodes) ? l.nodes : []).map((n) => String(n)).filter(Boolean)
    const nodes: HandWriteNodeRef[] = ids.map((nid) => ({
      id: nid,
      // 节点在库里查不到就露原始 id：说明内容写错了节点名，别悄悄吞掉
      title: nodeTitle.get(nid) ?? nid
    }))
    const steps = (Array.isArray(l.steps) ? l.steps : []).map((s) => String(s)).filter(Boolean)
    const pl = byId.get(lid)
    // 步骤数取「项目里真有几处校验」，因为进度也只按那几处记；没接项目时退回文案条数
    const stepCount = Math.max(pl?.stages.length ?? 0, steps.length, 0)
    return {
      id: lid,
      title: String(l.title ?? ''),
      short: String(l.short ?? ''),
      summary: String(l.summary ?? ''),
      nodes,
      steps,
      stepCount,
      // 通关了就算全做完；没通关只认项目里通过过的阶段数
      doneSteps: pl ? (pl.done ? stepCount : pl.stageDone.length) : 0,
      index: i + 1,
      done: pl?.done ?? false,
      unlocked: pl?.unlocked ?? true
    }
  })
  return { ...cardOf(f, prog?.doneCount ?? 0), levels, projectId: f.project ?? null }
}

/**
 * 节点 id → 标题。只查一次、只取两列：
 * 关卡要显示的是「这关节对着图谱里哪几节」，loadNodes() 那套带掌握度聚合的查询在这里太重。
 * 没有 db（首次启动、卷还没迁完）时退回空表，标题露 id，页面不因此打不开。
 */
function nodeTitles(): Map<string, string> {
  try {
    const rows = all<{ id: string; title: string }>('SELECT id, title FROM nodes')
    return new Map(rows.map((r) => [r.id, r.title]))
  } catch {
    return new Map()
  }
}

/**
 * 工作台的题目契约（老程序员陪练模式）。
 *
 * 内容里没写 coach 的题返回 null：调用方据此让卡片退回归档的关卡地图，
 * 而不是在一个「连要写哪个函数都不知道」的工作台里让 AI 瞎猜。
 * start 缺失时兜一个空壳——空编辑器里至少要有个能被调用的名字，
 * 否则第一次运行只会得到 "xxx is not defined"，那不是教学。
 */
export function handwriteCoachProfile(id: string): CoachProfile | null {
  const f = loadAll().find((x) => x.id === String(id ?? ''))
  const c = f?.coach
  if (!f || !c?.entry) return null
  const entry = String(c.entry)
  // 各关 nodes 的并集。工作台的题目描述下面要列「这题对着图谱里哪几节」，
  // 点一下直接进那一节——130 道题里有 114 道挂着 2~6 个节点，只给第一个会漏。
  // 标题在这里一次查完，前端不必再跑第二趟。
  const nodeTitle = nodeTitles()
  const seen = new Set<string>()
  const nodes: HandWriteNodeRef[] = []
  for (const l of f.levels ?? []) {
    for (const raw of Array.isArray(l.nodes) ? l.nodes : []) {
      const nid = String(raw ?? '').trim()
      if (!nid || seen.has(nid)) continue
      seen.add(nid)
      nodes.push({ id: nid, title: nodeTitle.get(nid) ?? nid })
    }
  }
  return {
    id: f.id,
    title: f.title,
    domain: f.domain ?? '',
    entry,
    signature: String(c.signature ?? `${entry}()`),
    brief: String(c.brief ?? f.tagline ?? ''),
    goal: String(c.goal ?? ''),
    // start 不再进编辑器：工作台只给空白 + 题目描述，写法完全由用户自己定。
    // 保留字段只是为了 ensureSession 能把历史遗留的 start 存档识别出来清掉。
    start: String(c.start ?? ''),
    nodes,
    runtime: f.runtime === 'node' || f.runtime === 'browser' ? f.runtime : undefined,
    tags: tagsOf(f)
  }
}