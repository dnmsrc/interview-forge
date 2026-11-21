/**
 * mini-deep-clone 的进关第一屏。
 *
 * 第 1 关：浅拷贝把默认配置改坏了；第 2 关：递归遇上环，爆栈。
 * 两屏连起来读，就是「拷一份」这句话从模糊到精确的过程。
 */

export const preludes = {
  lv1: {
    question: '「拷了一份」的配置，为什么调用方一改还是串到我这边？',
    route: '这条路怎么一步步逼到「递归拷贝」',
    scene: {
      title: '同一份配置，两层不同命',
      code: `const defaults = { theme: 'dark', ui: { font: 14 } }

function setup(opt) {
  const options = { ...opt }   // 浅拷贝：第一层是新对象
  options.theme = 'light'      // 改第一层，defaults 不受影响
  options.ui.font = 18         // 改第二层 —— 走的是同一块内存
}

setup(defaults)
log(defaults.theme)      // dark  —— 第一层确实隔开了
log(defaults.ui.font)    // 18    —— 第二层被改了`,
      view: [
        { label: 'defaults.theme', value: 'dark' },
        { label: 'defaults.ui.font', value: '18 · 被改了', stale: true, tag: '被改坏了' },
      ],
      note: '展开运算符只换第一层对象，第二层还指着同一块内存 —— 浅拷贝只挡一层。',
    },
    ask: [
      '「拷一份」到底要拷到第几层才算完？',
      '如果里面套的是数组、数组里再套对象，同一套逻辑怎么复用？',
    ],
    approach: [
      {
        idea: '用 { ...obj } / Object.assign({}, obj)',
        flaw: '只换第一层。嵌套对象、数组元素仍是共享引用，改深层照样影响原对象 —— 上面那段代码就是它。',
      },
      {
        idea: '用 JSON.parse(JSON.stringify(obj))',
        flaw: '能拷多层，但会悄悄丢东西：undefined、函数、Symbol 直接消失，Date 变成字符串；遇到循环引用直接抛错。它适合「纯 JSON 数据」这一种情况，不适合当通用解。',
      },
      {
        idea: '自己写递归：原始值直接返回，对象和数组各开一个新的',
        flaw: '这就是这一关的做法。要注意的是三条路必须分开：原始值（含 null）、数组（开 []，不能变成 {}）、对象（开 {}）。',
      },
    ],
    landing: '所以这一关先只做「对象 / 数组 / 嵌套」三件事：先让副本真的独立，再谈别的毛病。',
  },

  lv2: {
    question: '数据里有「指回自己」的引用，递归为什么直接爆栈？',
    route: '这条路怎么一步步逼到「记账 + 保型」',
    scene: {
      title: '两种写法，同一个死法',
      code: `function deepClone(v) {
  if (typeof v !== 'object' || v === null) return v
  const out = {}
  for (const k of Object.keys(v)) out[k] = deepClone(v[k])
  return out
}

const a = { n: 1 }
a.self = a          // 数据里一个指回自己的环

deepClone(a)        // Maximum call stack size exceeded`,
      view: [
        { label: 'deepClone(a)', value: '爆栈', stale: true, tag: '撑不住' },
        { label: '换 JSON 方案', value: '抛错：circular structure', stale: true, tag: '也不认' },
      ],
      note: '两种写法死在同一件事上：它们都不知道「这个对象我刚才已经拷过了」。',
    },
    ask: [
      '要在递归里认出「又回到了同一个对象」，你需要记住什么？',
      '同一个原对象在数据里出现两次，副本里应该得到两份，还是一份？',
    ],
    approach: [
      {
        idea: '给递归加一个层数上限，超了就停',
        flaw: '爆栈是被挡住了，但共享引用那类数据会拷出两份互不相干的副本，改一个另一个不变 —— 原本「它们是同一个东西」的语义丢了。',
      },
      {
        idea: '用 JSON.parse(JSON.stringify()) 兜底',
        flaw: '环直接抛错，连跑都跑不过去；而且 Date、undefined、函数都会变形或消失。',
      },
      {
        idea: '拿一张表记住「源对象 → 副本」',
        flaw: '这就是这一关的核心。用 WeakMap 而不是 Map：键是弱引用，原对象不用了，记账记录能跟着回收，不会拖住内存。注意登记要发生在填内容之前，否则自引用那一步又进递归。',
      },
      {
        idea: '再把 Date / RegExp 从「普通对象」里摘出来',
        flaw: '它们的内部状态不在可枚举属性上，按对象拆只会得到一个空壳；只能用各自的构造函数重建，RegExp 还要补 lastIndex。',
      },
    ],
    landing: '所以这一关分两步：先用 WeakMap 给递归一个终点，再处理那些「拆了就坏」的类型。',
  },
}