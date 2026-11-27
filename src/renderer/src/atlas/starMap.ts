/**
 * 知识星海 = 多片星云
 * ----------------------------------------------------------------------------
 * 原先整个星海只有前端一棵树，其它五科的知识点只活在题库里，点不到、也看不见。
 * 这里把每科各做成一棵树（各自 parse + 各自 layout），再整体平移到自己的星云中心，
 * 于是「前端」和「后端」不是同一棵树的两根枝，而是两张图上的两团光。
 *
 * 为什么各域分开布局而不是塞进一棵大树：
 *   1. 前端那棵是手写的语义树（谁由谁衍生），后端那棵是从题库 id 还原的（谁挂在谁下面），
 *      两套骨架混在一棵里会出现「HTML 的父节点是消息队列」这种荒诞父子关系；
 *   2. 分开后每个域可以有自己的中心，标签点一下就是一次平移，相机不用学新东西；
 *   3. 域内布局仍是原来的径向树，前端那棵的观感完全不变。
 *
 * 域中心用环形排布 + y 交错：单看每个域是一棵树，退到全景是几团有高差的星云，
 * 转起来能看出前后层次，而不是几张并排的平面图。
 */
import { parseKnowledge, type KEdge, type KNode } from './vueMap'
import { layoutTree, type Placed, type Vec3 } from './layout'
import { FE_MAP_SRC } from './feMap.data'
import { DOMAIN_BE_SRC, DOMAIN_CS_SRC, DOMAIN_AI_SRC, DOMAIN_ENG_SRC } from './domains.data'

export interface StarDomain {
  key: string
  label: string
  desc: string
  /** 该域根节点 id（合并后的带前缀 id） */
  rootId: string
  /** 星云中心（世界坐标） */
  center: Vec3
  /** 星云半径（世界单位），用于「飞过去」的取景距离 */
  radius: number
  /** 节点数 */
  count: number
  /** 该域的配色下标，图例与标签条用 */
  tone: number
}

export interface StarMap {
  nodes: KNode[]
  edges: KEdge[]
  byName: Map<string, KNode>
  roots: KNode[]
  pos: Map<string, Placed>
  domains: StarDomain[]
  /** 节点 → 所属域 key */
  domainOf: Map<string, string>
  /**
   * 跨域同名知识点：名字 → 出现的域（≥2 个才收录）。
   * 缓存三连、算法、CORS 预检这几组在三片星云里各写了一遍，
   * 不标出来用户会以为战例版里有新知识，或者以为自己在两处读同一份。
   */
  dupNames: Map<string, string[]>
  /**
   * 同一主题在别的星云也有：节点 id → 命中的主题簇（含其它域的 key）。
   * 光靠「名字完全相等」抓不到缓存三连这种——三个域的标题措辞各不相同
   * （「Cache Aside、穿透/击穿/雪崩」「缓存穿透/击穿/雪崩的成因与对策」
   * 「缓存穿透、击穿、雪崩的区分与防御」），但那确实是同一个知识点写了三遍。
   */
  crossTopic: Map<string, { label: string; domains: string[] }[]>
}

interface DomainDef {
  key: string
  label: string
  desc: string
  src: string
  tone: number
}

/**
 * 顺序即域的优先级：前端在最前（它是主赛道，也是唯一一棵手写语义树）。
 * 后面四片是从 content/nodes 的题库重建的。
 */
const DEFS: DomainDef[] = [
  { key: 'fe', label: '前端', desc: 'HTML/CSS/JS、Vue、工程化、性能与安全', src: FE_MAP_SRC, tone: 0 },
  { key: 'be', label: '后端', desc: 'Java 并发与 JVM、Spring、MySQL、Redis、MQ 与微服务', src: DOMAIN_BE_SRC, tone: 1 },
  { key: 'cs', label: '公共基础', desc: '操作系统、网络、算法、系统设计、DevOps 与安全', src: DOMAIN_CS_SRC, tone: 2 },
  { key: 'ai', label: 'AI Agent', desc: '大模型应用、上下文工程、工具与评测', src: DOMAIN_AI_SRC, tone: 3 },
  { key: 'eng', label: '工程难题', desc: '真实生产场景的故障、调优与取舍', src: DOMAIN_ENG_SRC, tone: 4 }
]

/**
 * 每片星云相对中心的 3D 方向。
 * 为什么不用「均匀铺在一个环上」：相机是俯视的（pitch ≈ -0.34），
 * 躺在同一水平面上的几个点投影到屏幕会被压成一条横线，
 * 于是五团光在画面里互相压字。改成显式给三维方向，让它们在深度上错开：
 * 后端往下（贴着视野下方）、公共基础往左、AI 往右上后方、工程往右前上方。
 */
const DOMAIN_DIRS: Record<string, Vec3> = {
  be: { x: 0.16, y: -0.82, z: 0.82 },
  cs: { x: -1.0, y: 0.18, z: 0.1 },
  ai: { x: 0.42, y: 0.86, z: -0.62 },
  eng: { x: 1.0, y: 0.34, z: 0.46 }
}

function bounds(placed: Map<string, Placed>, nodes: KNode[]): { c: Vec3; r: number } {
  let minX = Infinity, minY = Infinity, minZ = Infinity
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
  for (const n of nodes) {
    const p = placed.get(n.id)
    if (!p) continue
    minX = Math.min(minX, p.pos.x); maxX = Math.max(maxX, p.pos.x)
    minY = Math.min(minY, p.pos.y); maxY = Math.max(maxY, p.pos.y)
    minZ = Math.min(minZ, p.pos.z); maxZ = Math.max(maxZ, p.pos.z)
  }
  if (!Number.isFinite(minX)) return { c: { x: 0, y: 0, z: 0 }, r: 400 }
  const c = { x: (minX + maxX) / 2, y: (minY + maxY) / 2, z: (minZ + maxZ) / 2 }
  let r = 0
  for (const n of nodes) {
    const p = placed.get(n.id)
    if (!p) continue
    r = Math.max(r, Math.hypot(p.pos.x - c.x, p.pos.y - c.y, p.pos.z - c.z))
  }
  return { c, r: Math.max(r, 240) }
}

/**
 * 主题簇：跨域重复的知识点，靠名字相等抓不到，靠主题词能抓到。
 * 只收确认在多域重复出现的几组——宁可少标，不要标错（标错会让用户以为
 * 两个不同知识点是同一份材料）。
 */
const TOPIC_CLUSTERS: { id: string; label: string; re: RegExp }[] = [
  { id: 'cache-trio', label: '缓存穿透/击穿/雪崩', re: /(缓存|cache)[^。]{0,40}(穿透|击穿|雪崩)|(穿透|击穿|雪崩)[^。]{0,40}(缓存|cache)/i },
  { id: 'cors', label: '跨域与预检请求', re: /CORS|跨域|预检请求/i },
  { id: 'distlock', label: '分布式锁与超卖', re: /分布式锁|Redlock|fencing|看门狗/i },
  { id: 'backlog', label: '消息积压与重复消费', re: /消息积压|重复消费|消费幂等/ },
  { id: 'dsa', label: '算法与数据结构', re: /算法与数据结构|数据结构与算法/ }
]

export function buildStarMap(): StarMap {
  const nodes: KNode[] = []
  const edges: KEdge[] = []
  const byName = new Map<string, KNode>()
  const domainOf = new Map<string, string>()
  const parsed: { def: DomainDef; local: Map<string, Placed>; nodes: KNode[]; b: { c: Vec3; r: number } }[] = []

  for (const def of DEFS) {
    const tree = parseKnowledge(def.src, `${def.key}-`)
    const local = layoutTree(tree.nodes)
    const b = bounds(local, tree.nodes)
    for (const n of tree.nodes) {
      nodes.push(n)
      domainOf.set(n.id, def.key)
      // 跨域同名：先到先得（前端优先）。学习进度按名字回查，重名若互相覆盖，
      // 就会出现「点亮了后端的多态，前端的多态也亮了」这种串味。
      if (!byName.has(n.name)) byName.set(n.name, n)
    }
    for (const e of tree.edges) edges.push(e)
    parsed.push({ def, local, nodes: tree.nodes, b })
  }

  // 星云间距要按「最大那片」来定，否则前端那棵一放大就会把邻居吃掉一半
  const maxR = Math.max(...parsed.map((p) => p.b.r))
  const ring = Math.max(900, maxR * 1.9)

  // 统计同名节点分布在哪些域
  const nameDomains = new Map<string, string[]>()
  for (const n of nodes) {
    const k = domainOf.get(n.id) ?? ''
    const arr = nameDomains.get(n.name)
    if (!arr) nameDomains.set(n.name, [k])
    else if (!arr.includes(k)) arr.push(k)
  }
  const dupNames = new Map<string, string[]>()
  for (const [name, ks] of nameDomains) if (ks.length > 1) dupNames.set(name, ks)

  // 主题簇：先把每个节点归簇，再看同一簇是否跨了多个域
  const clusterHits = new Map<string, { nodeIds: string[]; domains: Set<string> }>()
  for (const c of TOPIC_CLUSTERS) clusterHits.set(c.id, { nodeIds: [], domains: new Set() })
  for (const n of nodes) {
    const hay = `${n.name}\u0000${n.desc ?? ''}`
    for (const c of TOPIC_CLUSTERS) {
      if (!c.re.test(hay)) continue
      const hit = clusterHits.get(c.id)!
      hit.nodeIds.push(n.id)
      const k = domainOf.get(n.id) ?? ''
      if (k) hit.domains.add(k)
    }
  }
  const crossTopic = new Map<string, { label: string; domains: string[] }[]>()
  for (const c of TOPIC_CLUSTERS) {
    const hit = clusterHits.get(c.id)!
    if (hit.domains.size < 2) continue
    for (const id of hit.nodeIds) {
      const own = domainOf.get(id) ?? ''
      const others = [...hit.domains].filter((k) => k !== own)
      if (!others.length) continue
      const arr = crossTopic.get(id) ?? []
      arr.push({ label: c.label, domains: others })
      crossTopic.set(id, arr)
    }
  }

  const pos = new Map<string, Placed>()
  const domains: StarDomain[] = []

  // 前端占中心：它是主赛道，也是唯一能从小缩到大的那棵
  parsed.forEach((p, i) => {
    let center: Vec3
    if (i === 0) {
      center = { x: 0, y: 0, z: 0 }
    } else {
      const dir = DOMAIN_DIRS[p.def.key] ?? { x: 1, y: 0, z: 0 }
      const l = Math.hypot(dir.x, dir.y, dir.z) || 1
      // 1.15：光心之间的距离要略大于两片半径之和，否则边缘会咬在一起
      const d = ring * 1.3
      center = {
        x: (dir.x / l) * d,
        y: (dir.y / l) * d,
        z: (dir.z / l) * d
      }
    }
    const dx = center.x - p.b.c.x
    const dy = center.y - p.b.c.y
    const dz = center.z - p.b.c.z
    for (const n of p.nodes) {
      const lp = p.local.get(n.id)
      if (!lp) continue
      pos.set(n.id, {
        pos: { x: lp.pos.x + dx, y: lp.pos.y + dy, z: lp.pos.z + dz },
        radius: lp.radius,
        branch: lp.branch
      })
    }
    domains.push({
      key: p.def.key,
      label: p.def.label,
      desc: p.def.desc,
      rootId: p.nodes.find((n) => !n.parentId)?.id ?? '',
      center,
      radius: p.b.r,
      count: p.nodes.length,
      tone: p.def.tone
    })
  })

  return {
    nodes,
    edges,
    byName,
    roots: nodes.filter((n) => !n.parentId),
    pos,
    domains,
    domainOf,
    dupNames,
    crossTopic
  }
}