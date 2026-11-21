// R51d：手写代码筛选页在深色主题下的观感（只截图，不做断言；浅色由 r51 断言）
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await sleep(800)

await cdp.evaluate(`return (function(){ location.hash = '#/handwrite'; return true })()`)
await cdp.waitFor(`!!document.querySelector('.hcard')`, 8000, '筛选页渲染')

// 切到深色：点顶栏那个外观按钮（图标按钮，只能按 aria-label 定位），直到 html[data-theme="dark"]
const dark = await cdp.evaluate(`return document.documentElement.dataset.theme || ''`)
if (dark !== 'dark') {
  for (let i = 0; i < 4; i++) {
    await cdp.clickSel('button[aria-label="切换外观主题"]')
    await sleep(400)
    const t = await cdp.evaluate(`return document.documentElement.dataset.theme || ''`)
    if (t === 'dark') break
  }
}
await sleep(400)
const theme = await cdp.evaluate(`return document.documentElement.dataset.theme || ''`)
console.log(`主题：${theme}`)
await cdp.shot('data/qa/r51-dark.png')

// 顺手量一下「简介」和卡片里正文的对比度是否够看（相对亮度比，WCAG 只用来当参照线）
const contrast = await cdp.evaluate(`return (function(){
  const lum = (c) => {
    const [r,g,b] = c.map(v => { v/=255; return v <= .03928 ? v/12.92 : Math.pow((v+.055)/1.055, 2.4) });
    return .2126*r + .7152*g + .0722*b;
  };
  const rgb = (s) => (s.match(/[\\d.]+/g) || []).slice(0,3).map(Number);
  const out = {};
  const tag = document.querySelector('.htag');
  const card = document.querySelector('.hcard');
  if (tag && card) {
    const fg = lum(rgb(getComputedStyle(tag).color));
    const bg = lum(rgb(getComputedStyle(card).backgroundColor));
    out.tag = Math.round(((Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05)) * 10) / 10;
  }
  return out;
})()`)
console.log(`简介对比度：${contrast.tag}:1（WCAG AA 正文线 4.5）`)
process.exit(0)