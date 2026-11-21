/**
 * 行级 diff：把「你现在这份代码」和「这一步写完之后该长的样子」对齐成左右两栏。
 *
 * 为什么自己写、不引 diff 库：
 * 1) 只用得上行级 LCS，代码最长也就几百行，O(n·m) 的 DP 在这台机器上是一瞬间的事；
 * 2) 展示形态要的是「左右并排 + 行号对齐」，和 patch 字符串（unified diff）不是一回事，
 *    引一个库还得再写一层转换。
 *
 * 输出是一串「行对」：`mod` 是左右都有但内容不同（这是用户最该看的东西），
 * `same` 用来撑上下文，`add` / `del` 只有一边有。
 */

export type DiffType = 'same' | 'mod' | 'add' | 'del'

export interface DiffRow {
  type: DiffType
  /** 左栏（用户当前代码）的内容与行号；`add` 行为空 */
  left?: string
  leftNo?: number
  /** 右栏（这一步的正确写法）的内容与行号；`del` 行为空 */
  right?: string
  rightNo?: number
}

/** 把源码切成行，末尾换行不额外算一行（和编辑器行号一致） */
function toLines(s: string): string[] {
  const t = String(s ?? '').replace(/\r\n?/g, '\n')
  if (!t) return []
  const lines = t.split('\n')
  if (lines.length && lines[lines.length - 1] === '') lines.pop()
  return lines
}

/**
 * 最长公共子序列：返回左右各自「保留」的下标集合。
 *
 * 用 Int32Array 压平二维表而不是 `number[][]`：几百行 × 几百行就是几万个小数组，
 * 展开成嵌套数组在 V8 里是明显的分配压力，而这个函数每次点开 diff 都会跑一遍。
 */
function lcsKeep(a: string[], b: string[]): { keepA: Set<number>; keepB: Set<number> } {
  const n = a.length
  const m = b.length
  const w = m + 1
  const dp = new Int32Array((n + 1) * w)
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * w + j] = a[i] === b[j]
        ? dp[(i + 1) * w + (j + 1)] + 1
        : Math.max(dp[(i + 1) * w + j], dp[i * w + (j + 1)])
    }
  }
  const keepA = new Set<number>()
  const keepB = new Set<number>()
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      keepA.add(i)
      keepB.add(j)
      i++
      j++
    } else if (dp[(i + 1) * w + j] >= dp[i * w + (j + 1)]) {
      i++
    } else {
      j++
    }
  }
  return { keepA, keepB }
}

/**
 * 逐行对齐两份代码。
 *
 * 连续的「这边删几行、那边加几行」会被配成若干 `mod` 行对——
 * 这正是人看 diff 时想知道的「这一行原来写的是什么、应该改成什么」。
 * 配不上对的（一边删得多、另一边加得少）剩下的按 `del` / `add` 单独占一行。
 */
export function diffLines(leftSrc: string, rightSrc: string): DiffRow[] {
  const a = toLines(leftSrc)
  const b = toLines(rightSrc)
  const { keepA, keepB } = lcsKeep(a, b)

  const rows: DiffRow[] = []
  let i = 0
  let j = 0
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && keepA.has(i) && keepB.has(j)) {
      rows.push({ type: 'same', left: a[i], leftNo: i + 1, right: b[j], rightNo: j + 1 })
      i++
      j++
      continue
    }
    // 收集一段连续的「左独有」和「右独有」，再按位置配成 mod
    const dels: DiffRow[] = []
    while (i < a.length && !keepA.has(i)) {
      dels.push({ type: 'del', left: a[i], leftNo: i + 1 })
      i++
    }
    const adds: DiffRow[] = []
    while (j < b.length && !keepB.has(j)) {
      adds.push({ type: 'add', right: b[j], rightNo: j + 1 })
      j++
    }
    const pairs = Math.min(dels.length, adds.length)
    for (let k = 0; k < pairs; k++) {
      rows.push({
        type: 'mod',
        left: dels[k].left, leftNo: dels[k].leftNo,
        right: adds[k].right, rightNo: adds[k].rightNo
      })
    }
    for (let k = pairs; k < dels.length; k++) rows.push(dels[k])
    for (let k = pairs; k < adds.length; k++) rows.push(adds[k])
  }
  return rows
}

/** 差异行数（mod / add / del 都算）：用来在按钮上写「差 N 行」，比写「差多少字」有用 */
export function diffCount(rows: DiffRow[]): number {
  return rows.filter((r) => r.type !== 'same').length
}

/** 只看差异时跳到的第一行（左栏行号优先，纯新增返回右栏行号） */
export function firstDiffLine(rows: DiffRow[]): { side: 'left' | 'right'; line: number } | null {
  const r = rows.find((x) => x.type !== 'same')
  if (!r) return null
  if (r.leftNo != null) return { side: 'left', line: r.leftNo }
  if (r.rightNo != null) return { side: 'right', line: r.rightNo }
  return null
}