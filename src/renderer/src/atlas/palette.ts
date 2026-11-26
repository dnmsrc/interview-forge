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
  /**
   * 已学节点的轮廓色：浅底用深墨、深底用近白，跟背景反相。
   * 3~4px 的点上「填充色相」几乎读不出来，但一圈反相轮廓能把点的视觉重量
   * 直接翻倍——这是缩略图级别唯一还站得住的差异。
   */
  rimRgb: [number, number, number]
  rimA: number
  /** 已学节点亮度补正：浅底统一压深会把已学也拖进中灰，这里把它拉回来 */
  litGain: number
  /** 未学节点：亮度乘子与去饱和度。两个一起压，才不会「只是暗一点的彩色」 */
  unlitGain: number
  unlitDesat: number
  /** 已学/未学标签的墨色乘子与透明度 */
  litLabelGain: number
  unlitLabelGain: number
  unlitLabelA: number
  /** 已学核相对半径（衬在形状上，跟色相解耦） */
  litCoreScale: number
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
  warnRgb: [255, 158, 107],
  rimRgb: [238, 246, 255],
  rimA: 0.82,
  litGain: 1.24,
  unlitGain: 0.9,
  unlitDesat: 0.9,
  litLabelGain: 1.16,
  unlitLabelGain: 0.66,
  unlitLabelA: 0.5,
  litCoreScale: 1.32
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
  warnRgb: [214, 96, 32],
  rimRgb: [22, 30, 46],
  rimA: 0.88,
  litGain: 1.46,
  // 浅底上「压暗」= 更醒目，所以未学不能靠压暗变淡：只去饱和、亮度维持，
  // 真正把它变淡的是 globalAlpha。否则未学的灰点比已学的彩点还抢眼。
  unlitGain: 1,
  unlitDesat: 0.92,
  litLabelGain: 0.5,
  unlitLabelGain: 0.72,
  // 0.46 时未学名字在 1× 下已经读不出来；未学的字还要用来找下一步，留到 0.55
  unlitLabelA: 0.55,
  litCoreScale: 1.32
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