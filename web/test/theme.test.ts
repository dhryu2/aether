/**
 * 화면 테마(시스템·라이트·다크) 시험 — 앱을 띄우지 않는다.
 *   실행: npx tsx web/test/theme.test.ts
 *
 * 왜 검사하나: 손으로 고정한 테마의 색 묶음은 기기 설정용 두 벌을 옮겨 적은 것이다. 한쪽만 고치면
 * "다크로 고정"한 사람에게만 옛 색이 남는다. 눈으로는 늦게 발견되므로 값이 같은지 못 박는다.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { applyTheme, parseTheme, THEME_KEY } from '../src/lib/theme'

const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const css = fs.readFileSync(path.join(WEB_DIR, 'src', 'index.css'), 'utf8')
const html = fs.readFileSync(path.join(WEB_DIR, 'index.html'), 'utf8')
// 첫 적용 스크립트는 CSP(script-src 'self') 때문에 인라인이 아니라 public의 외부 파일이다.
const themeInit = fs.readFileSync(path.join(WEB_DIR, 'public', 'theme-init.js'), 'utf8')

let pass = 0
let fail = 0
function check(ok: boolean, label: string, detail?: unknown) {
  if (ok) { pass++; console.log(`  ✅ ${label}`) }
  else { fail++; console.log(`  ❌ ${label}${detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`) }
}

/** 블록 안의 --c-* 선언을 이름 → 값으로. */
const varsOf = (block: string) => new Map([...block.matchAll(/(--c-[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]))
const diff = (a: Map<string, string>, b: Map<string, string>) =>
  [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k))

console.log('──────── 고정 테마의 색 묶음 ────────')
const systemLight = varsOf(css.match(/\n:root \{([\s\S]*?)\n\}/)?.[1] ?? '')
const systemDark = varsOf(css.match(/@media \(prefers-color-scheme: dark\) \{\s*:root \{([\s\S]*?)\n {2}\}/)?.[1] ?? '')
const forcedLight = varsOf(css.match(/\n:root\[data-theme='light'\] \{([\s\S]*?)\n\}/)?.[1] ?? '')
const forcedDark = varsOf(css.match(/\n:root\[data-theme='dark'\] \{([\s\S]*?)\n\}/)?.[1] ?? '')
check(systemLight.size > 20 && forcedLight.size > 20 && forcedDark.size > 20, '네 묶음을 모두 찾았다')
check(diff(systemLight, forcedLight).length === 0, '★ 라이트 고정 = 기기 설정 밝은 묶음', diff(systemLight, forcedLight))
check(diff(systemDark, forcedDark).length === 0, '★ 다크 고정 = 기기 설정 어두운 묶음', diff(systemDark, forcedDark))
check(/:root\[data-theme='light'\] \{\s*color-scheme: light;/.test(css) && /:root\[data-theme='dark'\] \{\s*color-scheme: dark;/.test(css), '고정 테마는 기본 입력칸·스크롤 막대 색도 맞춘다(color-scheme)')
// 기기 설정의 어두운 규칙은 "밝게 고정"이면 빠져야 한다. 맨 :root 블록 말고 다른 규칙이 손으로 고정한 밝은 화면을 덮지 않게.
const bareDarkRules = [...css.matchAll(/@media \(prefers-color-scheme: dark\) \{\s*([^{\s][^{]*)\{/g)]
  .map((m) => m[1].trim())
  .filter((sel) => sel !== ':root' && !sel.includes(":not([data-theme='light'])"))
check(bareDarkRules.length === 0, '★ 기기 설정용 어두운 규칙이 모두 "밝게 고정"을 비켜 간다', bareDarkRules)

console.log('\n──────── 저장값 읽기와 적용 ────────')
check(parseTheme('light') === 'light' && parseTheme('dark') === 'dark', '라이트·다크는 그대로')
check(parseTheme(null) === 'system' && parseTheme('blue') === 'system' && parseTheme('system') === 'system', '없거나 모르는 값은 기기 설정')
const root = { dataset: {} as DOMStringMap }
applyTheme('dark', root)
check(root.dataset.theme === 'dark', '다크로 고정하면 data-theme="dark"')
applyTheme('system', root)
check(!('theme' in root.dataset), '★ 시스템으로 되돌리면 속성을 지운다(기기 설정 규칙이 고른다)')
check(html.includes('<script src="/theme-init.js"></script>'), '★ index.html이 첫 적용 스크립트를 동기로 불러온다')
check(themeInit.includes(`localStorage.getItem('${THEME_KEY}')`), '★ 첫 적용 스크립트가 같은 키를 읽는다')

console.log(`\n${fail === 0 ? '✅' : '❌'} theme: ${pass} PASS / ${fail} FAIL`)
process.exit(fail === 0 ? 0 : 1)
