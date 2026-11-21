/**
 * shared 下的 .mjs 类型声明（依赖层是纯 ESM，主进程与 QA 脚本共用，不经过 TS 编译）。
 *
 * 放在独立文件里而不是 env.d.ts：env.d.ts 本身有 import/export，是「模块」，
 * 里面的 declare module 会被当成模块扩充去找一个真实存在的模块名——
 * 而 '@shared/xxx.mjs' 只是 vite/tsc 的路径别名，找不到，于是报 TS7016。
 * 这个文件不带任何顶层 import/export，才是真正的 ambient 声明。
 */

declare module '@shared/code-diagnose.mjs' {
  /**
   * 只扫描不执行：返回一条中文语法诊断，没问题时返回 null。
   * 字段与 shared/api.ts 的 CodeDiag 对齐（source 固定为 code）。
   */
  export function diagnoseSyntax(code: string): {
    source: 'code'
    kind: 'syntax' | 'runtime'
    title: string
    reason?: string
    fix?: string
    line?: number
    col?: number
    snippet?: string
  } | null
}