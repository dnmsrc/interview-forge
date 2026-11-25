/**
 * Vue 知识树的 3D 布局
 * ----------------------------------------------------------------------------
 * 不用力导向：力导向会让同一层挤成一个球，位置和「谁由谁衍生」无关。
 * 这里用径向树：每个子节点在父节点方向的锥内分叉，锥角随兄弟数变宽，
 * 步长随深度衰减——于是形状本身就是一棵树：主干近、叶子在梢，同一根枝的
 * 知识点天然挨在一起。
 *
 * 全部确定性（无随机数），同一份数据每次打开长得一样。
 */
import type { KNode } from './vueMap'

export interface Vec3 { x: number; y: number; z: number }

export interface Placed {
  pos: Vec3
  /** 绘制半径（世界单位），也用于 LOD 判断 */
  radius: number
  /** 所属的顶层分支下标，决定颜色 */
  branch: number
}

const GOLDEN = 2.399963229728653

const norm = (v: Vec3): Vec3 => {
  const l = Math.hypot(v.x, v.y, v.z) || 1
  return { x: v.x / l, y: v.y / l, z: v.z / l }
}
const add = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z })
const scale = (a: Vec3, k: number): Vec3 => ({ x: a.x * k, y: a.y * k, z: a.z * k })
const cross = (a: Vec3, b: Vec3): Vec3 => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x
})

/** 球面上第 i/n 个方向（斐波那契分布，点与点之间最均匀） */
function fibSphere(i: number, n: number): Vec3 {
  const y = 1 - (2 * (i + 0.5)) / n
  const r = Math.sqrt(Math.max(0, 1 - y * y))
  const th = GOLDEN * i
  return { x: Math.cos(th) * r, y, z: Math.sin(th) * r }
}

/**
 * 在父方向周围开一个锥，把 n 个子节点铺进去。
 * 螺旋排列（半径从中心往外、角度按黄金角错开），比单纯均分角度更不容易叠。
 */
function coneDirs(parent: Vec3, n: number, spread: number, seed: number): Vec3[] {
  const helper = Math.abs(parent.y) < 0.92 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 }
  const u = norm(cross(parent, helper))
  const v = cross(parent, u)
  const out: Vec3[] = []
  for (let i = 0; i < n; i++) {
    // 子节点少时也要散得开一点，否则一根枝会看起来像一根针
    const r = spread * (n === 1 ? 0.35 : Math.sqrt((i + 0.6) / n))
    const a = i * GOLDEN + seed
    out.push(norm(add(scale(parent, Math.cos(r)), add(
      scale(u, Math.sin(r) * Math.cos(a)),
      scale(v, Math.sin(r) * Math.sin(a))
    ))))
  }
  return out
}

const DENS = [13, 5.6, 3.5, 2.6, 2.0, 1.7]

export function layoutTree(nodes: KNode[]): Map<string, Placed> {
  const placed = new Map<string, Placed>()
  const children = new Map<string, KNode[]>()
  for (const n of nodes) {
    if (!n.parentId) continue
    const list = children.get(n.parentId)
    if (list) list.push(n)
    else children.set(n.parentId, [n])
  }
  const root = nodes.find((n) => !n.parentId)
  if (!root) return placed

  // 主干居中，八个分支沿球面均匀铺开
  placed.set(root.id, { pos: { x: 0, y: 0, z: 0 }, radius: DENS[0] + 0.35 * Math.log2(1 + root.size), branch: -1 })

  const walk = (node: KNode, dir: Vec3, branch: number) => {
    const kids = children.get(node.id) || []
    if (!kids.length) return
    const parent = placed.get(node.id)!
    // 只有一个孩子的节点不该被推开：链式结构保持父方向，枝才顺
    // 第一层（Vue 那种「一枝套八枝」）也要接近半球展开：锥角太小会把整棵子树压成一团
    const base = Math.min(1.5, 0.1 + 0.42 * Math.sqrt(Math.max(0, kids.length - 0.4)))
    const spread = node.depth === 0 ? 0 : Math.min(1.55, base * (node.depth === 1 ? 1.18 : 1))
    const dirs = kids.map((k, i) => node.depth === 0 ? fibSphere(i, kids.length) : coneDirs(dir, kids.length, spread, i * 0.7)[i])

    kids.forEach((kid, i) => {
      const childBranch = node.depth === 0 ? i : branch
      // 步长随深度衰减，再按子树规模略放——大枝伸得更长，树冠才有轮廓
      const decay = Math.pow(0.8, kid.depth)
      const boost = 0.8 + (0.35 * Math.log2(1 + kid.size)) / 3
      // 独苗链路（只有一个孩子）收紧，否则会从树冠里甩出几根长触角
      const chain = kids.length === 1 ? 0.62 : 1
      const step = Math.max(78, 300 * decay * boost * chain)
      const pos = add(parent.pos, scale(dirs[i], step))
      placed.set(kid.id, {
        pos,
        radius: DENS[Math.min(kid.depth, DENS.length - 1)] + 0.35 * Math.log2(1 + kid.size),
        branch: childBranch
      })
      walk(kid, dirs[i], childBranch)
    })
  }

  walk(root, { x: 0, y: 1, z: 0 }, -1)
  return placed
}