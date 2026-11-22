// r128: 工作台编辑器默认空白——不再预填题库 start 骨架
// 1) 打开 fe-browser-events 工作台，截图（编辑器应为空）
// 2) 直连主进程不可行，改从 UI 断言：编辑器无文本、无预设函数名
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
try {
  await cdp.metrics(1444, 881)
  await cdp.nav('/handwrite/fe-browser-events')
  await sleep(2600)

  const info = await cdp.evaluate(`return (() => {
      const ta = document.querySelector('textarea')
      const text = ta ? ta.value : null
      const bodyHasPreset = document.body.innerText.includes('createLoop')
      return { hasTextarea: !!ta, textLen: text == null ? -1 : text.length, text: text == null ? '' : text.slice(0, 80), bodyHasPreset }
    })()`)
  console.log('editor:', JSON.stringify(info))

  await cdp.shot('data/qa/r128-blank-editor.png')
  console.log('done')
} finally {
  await cdp.close()
}
