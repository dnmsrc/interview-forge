# 文档骨架与渲染模式

一段 HTML 从服务器发出来是**一串字节**，到你看见画面是**一棵 DOM 树**。中间浏览器只做了几个决定，但每一个都影响整页：用哪套盒模型、按什么编码解码、按多宽的视口排版。

这一节把这些决定按发生顺序讲一遍。看完你应该能回答：为什么少了 `<!DOCTYPE html>` 页面会「塌」、为什么 charset 写在后面会乱码、为什么手机打开桌面站会缩成一小坨。

## 一、浏览器拿到字节之后，先干什么

顺序本身就是重点。浏览器**不会**先建 DOM 再来关心编码——它先扫一遍字节流找编码声明，再按那个编码把字节解成字符，然后才做词法与语法分析。

```svg
<svg viewBox="0 0 720 168" xmlns="http://www.w3.org/2000/svg">
  <rect width="720" height="168" fill="#080d18"/>
  <text x="12" y="26" fill="#7aa2ff" font-size="12" font-family="system-ui">浏览器处理一段 HTML 的四个阶段</text>
  <g font-family="system-ui">
    <rect x="8" y="52" width="128" height="62" rx="6" fill="#0f1728" stroke="#2b3d5e"/>
    <text x="72" y="78" fill="#cbd5e1" font-size="13" text-anchor="middle">字节流</text>
    <text x="72" y="96" fill="#66788f" font-size="10" text-anchor="middle">bytes</text>

    <rect x="156" y="52" width="128" height="62" rx="6" fill="#1a1630" stroke="#7aa2ff"/>
    <text x="220" y="78" fill="#dce8ff" font-size="13" text-anchor="middle">预扫描</text>
    <text x="220" y="96" fill="#8fb6ff" font-size="10" text-anchor="middle">前 1024 字节找编码</text>

    <rect x="304" y="52" width="128" height="62" rx="6" fill="#0f1728" stroke="#2b3d5e"/>
    <text x="368" y="78" fill="#cbd5e1" font-size="13" text-anchor="middle">解码</text>
    <text x="368" y="96" fill="#66788f" font-size="10" text-anchor="middle">字节 → 字符</text>

    <rect x="452" y="52" width="128" height="62" rx="6" fill="#0f1728" stroke="#2b3d5e"/>
    <text x="516" y="78" fill="#cbd5e1" font-size="13" text-anchor="middle">解析</text>
    <text x="516" y="96" fill="#66788f" font-size="10" text-anchor="middle">词法 → 语法</text>

    <rect x="600" y="52" width="112" height="62" rx="6" fill="#0f2a24" stroke="#52d6a3"/>
    <text x="656" y="78" fill="#c9f5e4" font-size="13" text-anchor="middle">DOM</text>
    <text x="656" y="96" fill="#52d6a3" font-size="10" text-anchor="middle">可渲染</text>

    <g stroke="#3d5878" stroke-width="1.5" marker-end="url(#a)">
      <line x1="136" y1="83" x2="150" y2="83"/>
      <line x1="284" y1="83" x2="298" y2="83"/>
      <line x1="432" y1="83" x2="446" y2="83"/>
      <line x1="580" y1="83" x2="594" y2="83"/>
    </g>
    <text x="220" y="140" fill="#8fb6ff" font-size="10.5" text-anchor="middle">这一步决定了后面几步用什么规则</text>
    <text x="368" y="140" fill="#66788f" font-size="10.5" text-anchor="middle">编码错了，后面全错</text>
  </g>
  <defs>
    <marker id="a" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
      <path d="M0 0 L10 5 L0 10 z" fill="#3d5878"/>
    </marker>
  </defs>
</svg>
```

这个「先扫再解」的顺序，解释了本章大半的坑：**凡是参与解码和建树的前提，都必须出现在文档很靠前的位置**。

一个能用的最小骨架：

```html
<!DOCTYPE html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>页面标题</title>
    <link rel="stylesheet" href="/app.css">
  </head>
  <body>
    <main>能看见的内容</main>
  </body>
</html>
```

五行 `<head>` 里的东西各有硬性约束，下面逐条拆。

```key
这一节真正的主题不是「五个知识点」，而是一条规则：**顺序即语义**。
同样的标签，换个位置就可能完全失效（charset 落到 body 里无效，DOCTYPE 落进注释里等于没写）。
```

## 二、DOCTYPE：一行声明决定用哪套盒模型

`<!DOCTYPE html>` 看着像装饰，其实是浏览器选择「渲染模式」的开关。

```html
<!-- 标准模式：盒模型按 W3C 规则算 -->
<!DOCTYPE html>
<html>...</html>

<!-- 怪异模式（quirks）：少了声明，或者写错了 -->
<html>...</html>
```

三种写法的区别：

| 写法 | 模式 | 结果 |
| --- | --- | --- |
| `<!DOCTYPE html>` | 标准模式 | 现代规则 |
| 什么都不写 | 怪异模式 | 盒模型退化为 IE5 行为 |
| HTML4 长串 `<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 4.01//EN" "http://www.w3.org/TR/html4/strict.dtd">` | 标准模式（有 DTD 时） | 能用，但没必要 |

### 差异到底在哪

最典型的一条：`width` 算不算 padding 和 border。

```css
.box {
  width: 200px;
  padding: 20px;
  border: 5px solid #7aa2ff;
}
```

```svg
<svg viewBox="0 0 720 210" xmlns="http://www.w3.org/2000/svg">
  <rect width="720" height="210" fill="#080d18"/>
  <text x="14" y="24" fill="#7aa2ff" font-size="12" font-family="system-ui">同一个 .box 在两个模式下的实际占位</text>

  <g font-family="system-ui">
    <text x="14" y="52" fill="#52d6a3" font-size="12">标准模式：width 只管内容</text>
    <rect x="14" y="62" width="250" height="96" fill="none" stroke="#52d6a3" stroke-width="1.5" stroke-dasharray="4 3"/>
    <rect x="24" y="72" width="230" height="76" fill="#12241f" stroke="#52d6a3"/>
    <rect x="24" y="72" width="200" height="76" fill="#0f1728" stroke="#2b3d5e"/>
    <text x="124" y="116" fill="#cbd5e1" font-size="12" text-anchor="middle">内容 200</text>
    <text x="124" y="188" fill="#52d6a3" font-size="12" text-anchor="middle">总宽 200 + 20×2 + 5×2 = 250</text>

    <text x="380" y="52" fill="#ff8f6b" font-size="12">怪异模式：width 已经含了 padding 和 border</text>
    <rect x="380" y="62" width="200" height="96" fill="none" stroke="#ff8f6b" stroke-width="1.5" stroke-dasharray="4 3"/>
    <rect x="390" y="72" width="180" height="76" fill="#241414" stroke="#ff8f6b"/>
    <rect x="390" y="72" width="160" height="76" fill="#0f1728" stroke="#2b3d5e"/>
    <text x="470" y="116" fill="#cbd5e1" font-size="12" text-anchor="middle">内容 160</text>
    <text x="470" y="188" fill="#ff8f6b" font-size="12" text-anchor="middle">总宽 200，内容被挤掉 40</text>
  </g>
</svg>
```

容器的内边距加得越多，两种模式的差距就越大。这也是为什么老项目里 `box-sizing: border-box` 那么常见——它用 CSS 手动把怪异模式的行为拿回来，但**只在标准模式生效**。

怪异模式顺手改掉的东西还有一串，都不是你能靠 CSS 覆盖回来的：

- 行内元素底部的基线留白：图片下面那 3px 空隙，在怪异模式里表现不同
- 百分比高度：内容决定高度时，`height: 100%` 的解析路径不一样
- 表格字体不再从 `table` 继承，而是直接取初始值
- `margin: 0 auto` 在某些条件下不再水平居中

```pit
最常见的翻车方式是 `<html>` 前面有一个空行/注释，或者整页从中间某个片段开始拼，DOCTYPE 被漏到后面去了。
DOCTYPE 必须在文档第一个元素，**前面连注释都不要有**。
```

## 三、head 与 meta：charset 为什么要抢在最前面

预扫描窗口只有 **1024 字节**。浏览器的逻辑是：先扫这前 1KB 找 `<meta charset>`，找不到就按默认编码（通常是 UTF-8，老引擎是本地编码）开始解码。

```html
<!-- 正确：charset 在 head 第一行 -->
<head>
  <meta charset="UTF-8">
  <title>标题</title>
</head>

<!-- 错误：中间隔了太多注释或脚本，charset 被推到 1KB 之后 -->
<head>
  <!-- 一大段说明…… 超过 1024 字节 -->
  <meta charset="UTF-8">
</head>
```

```svg
<svg viewBox="0 0 720 170" xmlns="http://www.w3.org/2000/svg">
  <rect width="720" height="170" fill="#080d18"/>
  <text x="14" y="24" fill="#7aa2ff" font-size="12" font-family="system-ui">前 1024 字节是预扫描的窗口</text>
  <g font-family="system-ui">
    <rect x="14" y="42" width="184" height="34" fill="#1a1630" stroke="#7aa2ff"/>
    <text x="106" y="64" fill="#dce8ff" font-size="11.5" text-anchor="middle">meta charset</text>

    <rect x="198" y="42" width="242" height="34" fill="#0f1728" stroke="#2b3d5e"/>
    <text x="319" y="64" fill="#8a9ab4" font-size="11" text-anchor="middle">其余 head 内容</text>

    <line x1="198" y1="36" x2="198" y2="88" stroke="#52d6a3" stroke-dasharray="3 3"/>
    <text x="200" y="104" fill="#52d6a3" font-size="10.5">解码从第一个字节就开始了</text>

    <line x1="440" y1="36" x2="440" y2="88" stroke="#3d5878" stroke-dasharray="3 3"/>
    <text x="444" y="104" fill="#66788f" font-size="10.5">第 1024 字节</text>

    <rect x="440" y="42" width="266" height="34" fill="#0a0e1a" stroke="#2b3d5e" stroke-dasharray="4 3"/>
    <text x="573" y="64" fill="#5b6b83" font-size="11" text-anchor="middle">之后的 meta 已经不参与解码</text>
  </g>
</svg>
```

一旦浏览器按错的编码解了前几个字节，就已经生成了错字符，**后面再写 charset 也改不回来**。中文站表现为整页「锟斤拷」或者一串 `Ã¤Â¸Â` 之类。

```warn
`<meta http-equiv="Content-Type" content="text/html; charset=utf-8">` 是 HTML4 的写法，现代浏览器仍认，但优先级低于 `<meta charset>`。
两者冲突时以先出现的为准——所以**不要两个都写**，出问题时极难判断哪个生效了。
```

`<head>` 里其他常用成员，按「越靠前越影响解析」排序：

| 标签 | 作用 | 位置要求 |
| --- | --- | --- |
| `<meta charset>` | 定编码 | 前 1024 字节内 |
| `<meta viewport>` | 定移动端视口 | 越早越好，避免首屏按默认视口排版 |
| `<title>` | 标题、收藏、SEO | 会阻塞渲染，别塞大段文本 |
| `<link rel="stylesheet">` | 样式 | 阻塞首屏渲染（这正是想要的） |
| `<script>` | 脚本 | 默认阻塞解析，除非 `defer` / `async` |
| `<link rel="preload">` | 提前抓关键资源 | 越早越好 |

## 四、viewport：手机为什么把网页缩成一坨

移动浏览器有个历史包袱：早期网站都是按桌面宽度设计的。于是手机默认假造一个 **约 980px 宽** 的虚拟视口，把整页按 980px 排版，再等比缩放到屏幕宽度。

```html
<!-- 不做任何事：按 980px 排版，然后缩小 -->
<head>
  <title>桌面站</title>
</head>

<!-- 告诉浏览器：按设备实际宽度排版 -->
<meta name="viewport" content="width=device-width, initial-scale=1">
```

```svg
<svg viewBox="0 0 720 236" xmlns="http://www.w3.org/2000/svg">
  <rect width="720" height="236" fill="#080d18"/>
  <text x="14" y="24" fill="#7aa2ff" font-size="12" font-family="system-ui">同一份 CSS，两种视口下的实际字号</text>
  <g font-family="system-ui">
    <!-- 左：980 视口 -->
    <rect x="40" y="44" width="150" height="164" rx="16" fill="#0d1424" stroke="#3d5878" stroke-width="2"/>
    <rect x="52" y="58" width="126" height="136" fill="#0a0e1a"/>
    <text x="115" y="76" fill="#8a9ab4" font-size="7" text-anchor="middle">桌面布局 · 980px 宽</text>
    <g fill="#3a4a63">
      <rect x="58" y="84" width="114" height="4"/>
      <rect x="58" y="92" width="88" height="4"/>
      <rect x="58" y="100" width="104" height="4"/>
      <rect x="58" y="108" width="70" height="4"/>
    </g>
    <text x="115" y="196" fill="#ff8f6b" font-size="10.5" text-anchor="middle">字被缩到看不清</text>

    <!-- 右：device-width -->
    <rect x="248" y="44" width="150" height="164" rx="16" fill="#0d1424" stroke="#52d6a3" stroke-width="2"/>
    <rect x="260" y="58" width="126" height="136" fill="#0a0e1a"/>
    <text x="323" y="74" fill="#8a9ab4" font-size="9" text-anchor="middle">按设备宽 375px</text>
    <g fill="#cbd5e1">
      <rect x="266" y="84" width="110" height="7"/>
      <rect x="266" y="96" width="86" height="7"/>
      <rect x="266" y="108" width="102" height="7"/>
      <rect x="266" y="120" width="68" height="7"/>
    </g>
    <text x="323" y="196" fill="#52d6a3" font-size="10.5" text-anchor="middle">字号正常</text>

    <text x="440" y="88" fill="#cbd5e1" font-size="12">content 里两个值缺一不可：</text>
    <text x="440" y="112" fill="#8fb6ff" font-size="11.5" font-family="monospace">width=device-width</text>
    <text x="440" y="128" fill="#66788f" font-size="10.5">按设备宽度排版</text>
    <text x="440" y="150" fill="#8fb6ff" font-size="11.5" font-family="monospace">initial-scale=1</text>
    <text x="440" y="166" fill="#66788f" font-size="10.5">初始不缩放，与设备像素比对齐</text>
  </g>
</svg>
```

```pit
`user-scalable=no` 和 `maximum-scale=1` 会禁掉双指缩放。
这是无障碍（WCAG 1.4.4）明确不允许的：视障用户要靠放大来读。
只为了「防止布局被撑歪」而禁用缩放，代价是让人根本读不了。
```

全面屏的刘海与圆角另有一组值：

```html
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
```

```css
/* 配合 viewport-fit=cover，把内容让进安全区 */
body {
  padding: env(safe-area-inset-top) env(safe-area-inset-right)
           env(safe-area-inset-bottom) env(safe-area-inset-left);
}
```

不写 `viewport-fit=cover` 时，浏览器会自动把页面限制在安全区内，你也就用不到 `env()` 了。写了 cover 就必须自己补安全区，否则刘海会盖住内容。

## 五、资源提示：把关键资源的等待提前

页面变慢，一半时间花在「等」：DNS 查询、TCP 握手、TLS 协商。这些都能在解析到 `<link>` 之前就发起。

```html
<!-- 1. 提前建连：省掉 DNS + TCP + TLS 三次往返 -->
<link rel="preconnect" href="https://cdn.example.com">

<!-- 2. 只提前解析域名：兼容性更好，代价更小 -->
<link rel="dns-prefetch" href="https://cdn.example.com">

<!-- 3. 提前抓取当前页马上要用的资源，并给出优先级 -->
<link rel="preload" href="/fonts/inter.woff2" as="font" type="font/woff2" crossorigin>

<!-- 4. 提前抓取「下一个页面」要用的资源，空闲时才做 -->
<link rel="prefetch" href="/next-page.js">
```

```svg
<svg viewBox="0 0 720 216" xmlns="http://www.w3.org/2000/svg">
  <rect width="720" height="216" fill="#080d18"/>
  <text x="14" y="24" fill="#7aa2ff" font-size="12" font-family="system-ui">同一份关键请求，加不加 preconnect 的差别</text>
  <g font-family="system-ui" font-size="10.5">
    <!-- 上：无 -->
    <text x="14" y="52" fill="#ff8f6b">没有 preconnect</text>
    <rect x="120" y="40" width="80" height="16" fill="#3a2230" stroke="#ff8f6b"/>
    <text x="160" y="52" fill="#ffd0bd" text-anchor="middle">DNS</text>
    <rect x="200" y="40" width="80" height="16" fill="#3a2230" stroke="#ff8f6b"/>
    <text x="240" y="52" fill="#ffd0bd" text-anchor="middle">TCP</text>
    <rect x="280" y="40" width="80" height="16" fill="#3a2230" stroke="#ff8f6b"/>
    <text x="320" y="52" fill="#ffd0bd" text-anchor="middle">TLS</text>
    <rect x="360" y="40" width="160" height="16" fill="#1a2a3f" stroke="#3d5878"/>
    <text x="440" y="52" fill="#9fb0cc" text-anchor="middle">请求 + 响应</text>

    <!-- 下：有 -->
    <text x="14" y="112" fill="#52d6a3">用了 preconnect</text>
    <rect x="120" y="100" width="240" height="16" fill="#12241f" stroke="#52d6a3" stroke-dasharray="4 3"/>
    <text x="240" y="112" fill="#8fe8c6" text-anchor="middle">解析 HTML 的同时就建连</text>
    <rect x="360" y="100" width="160" height="16" fill="#1a2a3f" stroke="#3d5878"/>
    <text x="440" y="112" fill="#9fb0cc" text-anchor="middle">请求 + 响应</text>

    <line x1="360" y1="70" x2="360" y2="150" stroke="#52d6a3" stroke-dasharray="3 3"/>
    <text x="368" y="146" fill="#52d6a3" font-size="10.5">省下的就是这 240ms</text>
    <text x="14" y="182" fill="#66788f" font-size="10.5">关键路径上的每个往返大约 50–120ms，三个往返叠起来就是首屏可见时间的差距。</text>
  </g>
</svg>
```

| 提示 | 提前做什么 | 什么时候用 | 误用后果 |
| --- | --- | --- | --- |
| `dns-prefetch` | 只做 DNS | 第三方域名的兜底方案 | 几乎无成本 |
| `preconnect` | DNS + TCP + TLS | 确定马上要连的 CDN / 接口域 | 连太多会占满连接池 |
| `preload` | 抓取并缓存**当前页**资源 | 字体、首屏大图、关键 CSS | 抓了却没用 → 控制台告警 + 白占带宽 |
| `prefetch` | 空闲时抓**下一页**资源 | 明确的多步流程 | 抢当前页带宽 |

```pit
`preload` 最常见的错是「抓了但页面没用上」：比如 preload 了 `inter.woff2`，但 CSS 里的 `@font-face` 指向另一个文件名。
浏览器会报 `The resource was preloaded but not used within a few seconds`，这份带宽就白花了。
另外 `as` 必须写对（`font` / `style` / `script` / `image`），写错会导致优先级和 CORS 行为都不对。
```

## 六、块级与行内：display 的默认值决定谁能套谁

标签的默认 `display` 决定两件事：**怎么占空间**，和**能不能包住别人**。

```html
<div>块级：独占一行，宽度默认撑满父容器</div>
<div>块级：所以我会掉到下一行</div>

<span>行内：</span><span>并排走，宽度只包住自己的字</span>
```

```svg
<svg viewBox="0 0 720 196" xmlns="http://www.w3.org/2000/svg">
  <rect width="720" height="196" fill="#080d18"/>
  <g font-family="system-ui">
    <text x="14" y="22" fill="#7aa2ff" font-size="12">块级（block）：一个占一行</text>
    <rect x="14" y="32" width="330" height="42" fill="#12203a" stroke="#7aa2ff"/>
    <text x="179" y="58" fill="#cfe0ff" font-size="11.5" text-anchor="middle">div</text>
    <rect x="14" y="80" width="330" height="42" fill="#12203a" stroke="#7aa2ff"/>
    <text x="179" y="106" fill="#cfe0ff" font-size="11.5" text-anchor="middle">div</text>
    <text x="14" y="142" fill="#66788f" font-size="10.5">宽度不写也撑满，换行是默认行为</text>

    <text x="376" y="22" fill="#52d6a3" font-size="12">行内（inline）：排成一行，宽度由内容决定</text>
    <rect x="376" y="32" width="330" height="42" fill="#0d1424" stroke="#2b3d5e"/>
    <rect x="382" y="40" width="92" height="26" fill="#12241f" stroke="#52d6a3"/>
    <text x="428" y="57" fill="#c9f5e4" font-size="11" text-anchor="middle">span</text>
    <rect x="480" y="40" width="150" height="26" fill="#12241f" stroke="#52d6a3"/>
    <text x="555" y="57" fill="#c9f5e4" font-size="11" text-anchor="middle">span（更长）</text>
    <text x="376" y="96" fill="#66788f" font-size="10.5">宽度 = 内容宽，不留空</text>
    <text x="376" y="114" fill="#66788f" font-size="10.5">上下 margin 不会撑开父容器</text>
  </g>
</svg>
```

禁止嵌套的规则也要记：**行内元素不能包块级元素**。

```html
<!-- 会被浏览器拆开，DOM 与写的结构不一致 -->
<a href="/x"><div>标题</div></a>

<!-- HTML5 里 a 可以包块级，但 span / p 不行 -->
<a href="/x"><div>可以，a 是透明内容模型</div></a>
<p><div>不行，p 遇到 div 直接闭合</div></p>
```

```pit
`<p>` 里放 `<div>` 是最隐蔽的一种：浏览器解析时会把 `<p>` 提前闭合，页面上看起来「还行」，
但 DOM 结构已经完全不是写的那样，CSS 选择器和 JS 的 `querySelector` 会一起失效。
调试时先看 Elements 面板里的**实际结构**，别看你写的源码。
```

常用 `display` 值的取舍：

| 值 | 占位方式 | 典型用途 |
| --- | --- | --- |
| `block` | 独占一行 | 布局容器、段落 |
| `inline` | 排一行，宽随内容 | 文字内的强调、链接 |
| `inline-block` | 排一行，可设宽高 | 按钮、标签 |
| `flex` / `grid` | 块级容器 + 子项布局 | 任何成组布局 |
| `none` | 不渲染、不占位 | 条件显示 |

## 七、动手练：把一个坏骨架修好

下面这份骨架有四处问题：缺 DOCTYPE、charset 位置太靠后、没有 viewport、块级写进了 `p` 里。

点「运行」看它现在是什么样，然后自己改，改完再点「重新运行」。

```html-run
<h1>我的第一个页面</h1>
<p>这段文字现在应该是乱码或者显示不正常。</p>
<p><div>这个 div 会把 p 提前闭合</div></p>
<div>最后一行</div>
```

任务清单：

1. 在最前面补 `<!DOCTYPE html>`，观察盒模型有没有变化
2. 把 `<meta charset="UTF-8">` 挪到 `<head>` 第一行
3. 补 `<meta name="viewport" content="width=device-width, initial-scale=1">`
4. 把 `p` 里的 `div` 换成 `span`，或者把 `div` 提到 `p` 外面

```tip
改完不一定「看起来」变了——这恰恰是这一节要说的：
DOCTYPE、charset、viewport 影响的是**解析和排版规则**，不是某个具体样式。
规则错了整页都会歪，规则对了你也看不到「多出来的东西」。
```