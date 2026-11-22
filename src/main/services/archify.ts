/**
 * archify 交互图形服务：把模型输出的 archify JSON 渲染成可交互的网页图形。
 *
 * 引擎是现成的（@tt-a1i/archify-dsh 的 skill 包里带着完整 CLI：schema 校验 +
 * 渲染 + 投递），这里不重写渲染——只做三件事：
 * 1) 探测 CLI 与 node 可执行文件（本机 dsh profile 里就有一份；设置里也可以手动指定）；
 * 2) 补齐应用侧字段（meta.output / quality_profile 等——这些是「渲染系统」说了算的，
 *    不该让模型操心），然后跑 validate 校验；
 * 3) 校验失败自动让模型修一轮（把 schema 错误发回去），还不行就把错误原样带回，
 *    对话里回落成普通代码块——图形是锦上添花，不能让它挡住对话。
 *
 * 产出用 deliver 而不是 finalize：finalize 的 browser-check 要拉起真实浏览器，
 * 应用内嵌场景不需要浏览器证据（图形马上就在 iframe 里显示，对不对一眼可见），
 * deliver 快且零浏览器依赖。
 */
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { app } from 'electron'
import type { ArchifyResult } from '../../shared/api'

const execFileP = promisify(execFile)

/** 渲染产出的根目录：userData 下，卸载应用一并回收 */
function diagramsRoot(): string {
  return path.join(app.getPath('userData'), 'diagrams')
}

/** 候选 CLI 路径：本机 dsh profile > 项目 vendor */
function cliCandidates(): string[] {
  const home = os.homedir()
  return [
    path.join(home, '.dsh', 'profiles', 'desktop', 'node_modules', '@tt-a1i', 'archify-dsh', 'skills', 'archify', 'bin', 'archify.mjs'),
    path.join(process.cwd(), 'vendor', 'archify', 'bin', 'archify.mjs')
  ]
}

let resolvedCli: string | null = null

/** 找到能用的 CLI；找不到返回 null（界面提示回落成代码块） */
export function resolveArchifyCli(): string | null {
  if (resolvedCli && fs.existsSync(resolvedCli)) return resolvedCli
  for (const p of cliCandidates()) {
    if (fs.existsSync(p)) { resolvedCli = p; return p }
  }
  return null
}

/**
 * 补齐应用侧字段 + 宽松清洗。模型给的 JSON 字段名大体对、但常漏 schema_version
 * 或把 meta.output 写错——这些是「渲染系统」的字段，由这里统一填，不算改模型的图。
 * 真正属于模型的路（lanes/nodes/edges、participants/messages）一个字段都不动。
 */
export function normalizeCandidate(type: 'workflow' | 'sequence', raw: string): { json: string; title: string } | { error: string } {
  let obj: any
  try {
    // 模型偶尔把 JSON 包在 ```json 围栏里再吐一次：剥掉
    const stripped = String(raw ?? '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '')
    obj = JSON.parse(stripped)
  } catch (e: any) {
    return { error: `JSON 解析失败：${String(e?.message ?? e).slice(0, 160)}` }
  }
  if (typeof obj !== 'object' || obj === null) return { error: 'JSON 不是一个对象' }
  obj.schema_version = 1
  obj.diagram_type = type
  obj.meta = typeof obj.meta === 'object' && obj.meta !== null ? obj.meta : {}
  obj.meta.output = 'diagram.html'
  obj.meta.quality_profile = 'showcase'
  obj.meta.animation = 'none'
  if (!obj.meta.locale) obj.meta.locale = 'zh-CN'
  return { json: JSON.stringify(obj, null, 2), title: String(obj.meta.title ?? type) }
}

function runCli(cli: string, args: string[], cwd: string, env: Record<string, string>): Promise<{ stdout: string; stderr: string; code: number }> {
  return execFileP('node', [cli, ...args], { cwd, env: { ...process.env, ...env }, maxBuffer: 32 * 1024 * 1024, timeout: 120000 })
    .then((r) => ({ stdout: r.stdout, stderr: r.stderr, code: 0 }))
    .catch((e: any) => ({ stdout: String(e?.stdout ?? ''), stderr: String(e?.stderr ?? e?.message ?? ''), code: Number(e?.code ?? 1) }))
}

/** 一次校验 + 交付。校验失败把 schema 错误摘出来（自动修复要用） */
async function validateAndDeliver(
  type: 'workflow' | 'sequence', candidateJson: string, dir: string
): Promise<{ ok: boolean; schemaError?: string; deliverError?: string; file?: string }> {
  const cli = resolveArchifyCli()
  if (!cli) return { ok: false, schemaError: 'archify CLI 没找到' }
  const candidate = path.join(dir, 'candidate.json')
  fs.writeFileSync(candidate, candidateJson, 'utf8')

  const v = await runCli(cli, ['validate', type, 'candidate.json', '--json'], dir, {})
  if (v.code !== 0) {
    // 失败原因进 detach 日志：schema 错误原文是自动修复提示词的输入，也是排障的线索
    console.warn('[archify] validate failed:', v.stdout.slice(0, 400), v.stderr.slice(0, 200))
    return { ok: false, schemaError: schemaErrorOf(v) }
  }
  const d = await runCli(cli, ['deliver', type, 'candidate.json', 'diagram.html', '--json'], dir, {})
  if (d.code !== 0) {
    console.warn('[archify] deliver failed:', d.stdout.slice(0, 400), d.stderr.slice(0, 200))
    return { ok: false, deliverError: (d.stderr || d.stdout || 'deliver 失败').slice(0, 300) }
  }
  const file = path.join(dir, 'diagram.html')
  if (!fs.existsSync(file) || fs.statSync(file).size < 200) {
    return { ok: false, deliverError: 'deliver 成功但没有产出 HTML' }
  }
  return { ok: true, file }
}

/** schema 错误摘录：validate 的 stdout 是 JSON 回执，里面带 supportedFixes / subject */
function schemaErrorOf(v: { stdout: string; stderr: string }): string {
  try {
    const receipt = JSON.parse(v.stdout)
    const s = JSON.stringify(receipt)
    return s.slice(0, 500)
  } catch {
    return (v.stderr || v.stdout || '校验失败（无详细信息）').slice(0, 500)
  }
}

/** 自动修复的提示词：把 schema 错误与原 JSON 发回去，只要修好的 JSON */
export const REPAIR_SYSTEM = `你是 JSON 修复器。输入是一份 archify 图形 JSON 和它的校验错误。把错误修好，输出修好的完整 JSON。
规则：
1. 只输出 JSON 本体，不要围栏、不要说明。
2. 字段名严格照输入里已有的写；错误说哪个字段多了/少了/类型错了，就只改那里。
3. 别改图形的含义：节点、连线、参与者的 label 和结构保持原样。`

/**
 * 渲染一张交互图形。校验失败自动修一轮（模型调用走 strong 端点），再失败就如实返回错误。
 */
export async function archifyRender(
  id: string, type: 'workflow' | 'sequence', rawJson: string,
  repair?: (schemaError: string, json: string) => Promise<string>
): Promise<ArchifyResult> {
  void id
  const cli = resolveArchifyCli()
  if (!cli) {
    return { ok: false, type, note: 'archify 引擎没找到：图形显示为代码块。把 @tt-a1i/archify-dsh 装到本机 dsh profile 或项目 vendor/ 下即可启用' }
  }
  const norm = normalizeCandidate(type, rawJson)
  if ('error' in norm) return { ok: false, type, note: norm.error }

  const dir = path.join(diagramsRoot(), `${type}-${randomUUID().slice(0, 8)}`)
  fs.mkdirSync(dir, { recursive: true })

  let r = await validateAndDeliver(type, norm.json, dir)
  let note = ''
  // 自动修复：只有一轮——图形是陪衬，多轮修复会把对话拖成图形调试
  if (!r.ok && r.schemaError && repair) {
    try {
      const fixed = await repair(r.schemaError, norm.json)
      const norm2 = normalizeCandidate(type, fixed)
      if ('json' in norm2) {
        const dir2 = path.join(dir, 'repair')
        fs.mkdirSync(dir2, { recursive: true })
        r = await validateAndDeliver(type, norm2.json, dir2)
        if (r.ok) note = '模型输出校验失败过一次，已自动修好'
      }
    } catch { /* 修复调用失败就按原错误回落 */ }
  }
  if (!r.ok || !r.file) {
    const why = r.schemaError ?? r.deliverError ?? '未知原因'
    return { ok: false, type, note: `图形渲染失败，对话里显示为代码块。原因：${why}` }
  }
  return { ok: true, type, html: fs.readFileSync(r.file, 'utf8'), file: r.file, note }
}
