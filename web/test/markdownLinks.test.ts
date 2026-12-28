/**
 * 마크다운 링크·이미지 걸러내기 — 모델이 쓴 글의 주소는 http(s)·mailto만 열고 새 탭에서 연다. 이미지는 불러오지 않는다.
 *   실행: npx tsx web/test/markdownLinks.test.ts
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as React from 'react'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

let pass = 0
let fail = 0
function check(name: string, cond: boolean, detail?: unknown) {
  cond ? pass++ : fail++
  console.log(`${cond ? '✅' : '❌'} ${name}${cond || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`)
}

;(globalThis as { React?: unknown }).React = React

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/components/Markdown.tsx')
const vite = await createServer({
  configFile: false,
  root: path.resolve(path.dirname(SRC), '../..'),
  appType: 'custom',
  logLevel: 'silent',
  server: { middlewareMode: true, hmr: false, watch: null },
  ssr: { noExternal: ['react-syntax-highlighter'] },
})
const { Markdown } = await vite.ssrLoadModule('/src/components/Markdown.tsx')
const render = (md: string) => renderToStaticMarkup(createElement(Markdown, { children: md }))

const ok = render('[문서](https://example.com/a)')
check('https 링크는 새 탭에서 열린다', /<a href="https:\/\/example\.com\/a" target="_blank" rel="noopener noreferrer">문서<\/a>/.test(ok), ok)
check('http 링크도 열린다', /<a href="http:\/\/example\.com\/"/.test(render('[x](http://example.com/)')))
for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', '/api/sessions', '//evil.example/x']) {
  const html = render(`[클릭](${bad})`)
  check(`위험한 주소는 링크가 되지 않는다: ${bad}`, !/<a\b/.test(html) && !html.includes(bad) && html.includes('클릭'), html)
}
const img = render('![사진](https://example.com/a.png)')
check('이미지는 <img>로 불러오지 않고 링크 글자만 둔다', !/<img\b/.test(img) && /<a href="https:\/\/example\.com\/a\.png" target="_blank" rel="noopener noreferrer">사진<\/a>/.test(img), img)
const imgBad = render('![대체글](javascript:alert(1))')
check('위험한 이미지 주소는 대체 글자만 남는다', !/<img\b|<a\b/.test(imgBad) && imgBad.includes('대체글'), imgBad)
const imgRel = render('![내부](/api/sessions)')
check('내부 경로 이미지도 불러오지 않는다', !/<img\b/.test(imgRel) && !/<a\b/.test(imgRel), imgRel)
const table = render('| a | b |\n|---|---|\n| 1 | 2 |')
check('표는 가로 스크롤 상자 안에 그린다', /<div class="md-table-wrap scroll-area"><table>/.test(table), table)

console.log(`\n${pass} pass / ${fail} fail`)
await vite.close()
process.exit(fail ? 1 : 0)
