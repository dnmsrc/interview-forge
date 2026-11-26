/**
 * 知识星海的画布配色（亮/暗两套）
 * ----------------------------------------------------------------------------
 * 为什么单独一层而不是写死在 render() 里：画布是命令式绘制，拿不到 CSS 变量
 * 的自动继承；而应用主题是全局的（lib/theme.ts 写 html[data-theme]），页面必须跟着走。
 * 这里把「同一个语义色在两种主题下各长什么样」集中成一张表，render 只按语义取用，
 * 不再出现「暗色图在浅色窗口里像一块黑斑」。
 *
 * 浅底和深底不是简单反色：
 *   - 深色底是自发光（节点越亮越前），所以颜色保持原饱和度、靠光晕扩散；
 *   - 浅色底是吸光（节点越深越前），必须把颜色压深，否则黄/青分支在浅底上几乎不可见，
 *     光晕也要收，不然一圈浅色雾会糊成一块脏。
 */

export interface AxTone {
  dark: boolean
  /** 背景径向渐变：内圈亮、外圈暗 */
  bg0: string
  bg1: string
  /** 标签底板 alpha，按层级递淡（根/主枝 > 二级 > 更深） */
  plate: [number, number, number, number]
  /** 标签文字亮度乘子：深底提亮、浅底压深 */
  labelGain: number
  /** 节点主色亮度乘子 */
  nodeGain: number
  /** 光晕透明度乘子（浅底要收） */
  haloGain: number
  /** 结构线基础透明度 */
  edgeBase: number
  /** 语义曲线透明度乘子 */
  edgeGain: number
  /** canvas 内「从这里开始」标记 */
  startBg: string
  startLine: string
  startText: string
  /** 遗忘警报色（暖橙），弱记忆节点的染色目标 */
  warnRgb: [number, number, number]
}

const DARK: AxTone = {
  dark: true,
  bg0: '#0b1020',
  bg1: '#05070f',
  plate: [7, 11, 22, 0.72],
  labelGain: 1,
  nodeGain: 1,
  haloGain: 1,
  edgeBase: 0.1,
  edgeGain: 1,
  startBg: 'rgba(9, 14, 28, 0.92)',
  startLine: 'rgba(127, 214, 255, 0.62)',
  startText: '#a8ddff',
  warnRgb: [255, 158, 107]
}

const LIGHT: AxTone = {
  dark: false,
  bg0: '#f7f9fd',
  bg1: '#e8eef8',
  plate: [255, 255, 255, 0.82],
  labelGain: 0.6,
  nodeGain: 0.74,
  haloGain: 0.55,
  edgeBase: 0.14,
  edgeGain: 0.78,
  startBg: 'rgba(255, 255, 255, 0.96)',
  startLine: 'rgba(37, 99, 235, 0.55)',
  startText: '#1d4ed8',
  warnRgb: [214, 96, 32]
}

export function axTone(dark: boolean): AxTone {
  return dark ? DARK : LIGHT
}

/** 两色按比例插值，k=0 取 a、k=1 取 b */
export function mixRgb(
  a: [number, number, number],
  b: [number, number, number],
  k: number
): [number, number, number] {
  const t = Math.max(0, Math.min(1, k))
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t
  ]
}