/**
 * 화면 번역 사전 검사 — 정적 검사, 앱을 띄우지 않는다.
 *   실행: npx tsx web/test/i18nIntegrity.test.ts
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { Dict } from '../src/lib/i18n/types'

let pass = 0
let fail = 0
function check(cond: boolean, name: string, detail?: unknown) {
  console.log(`  ${cond ? '✅' : '❌'} ${name}${cond || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`)
  if (cond) pass++; else fail++
}

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src')
const I18N = path.join(SRC, 'lib/i18n')

async function main() {
  const dict: Dict = {}
  const duplicated: string[] = []
  for (const file of fs.readdirSync(I18N).filter((f) => f !== 'index.ts' && f !== 'types.ts')) {
    const mod = (await import(pathToFileURL(path.join(I18N, file)).href)) as Record<string, Dict>
    for (const part of Object.values(mod)) {
      for (const [key, entry] of Object.entries(part)) {
        if (key in dict) duplicated.push(key)
        dict[key] = entry
      }
    }
  }
  const entries = Object.entries(dict)
  const params = (s: string) => [...new Set(s.match(/\{\w+\}/g) ?? [])].sort().join()
  const keys = (bad: (e: Dict[string]) => boolean) => entries.filter(([, e]) => bad(e)).map(([k]) => k)

  check(entries.length > 500, `사전 항목 ${entries.length}개`)
  check(duplicated.length === 0, '사전 조각끼리 같은 키가 없다', duplicated)
  const empty = keys((e) => !e.ko?.trim() || !e.en?.trim())
  check(empty.length === 0, 'ko와 en이 모두 비어 있지 않다', empty)
  const hangul = keys((e) => /[가-힣]/.test(e.en))
  check(hangul.length === 0, 'en에 한글이 없다', hangul)
  const mismatch = keys((e) => params(e.ko) !== params(e.en))
  check(mismatch.length === 0, 'ko와 en의 자리표시자가 같다', mismatch)

  // t('키'), safeT('키'), translate(locale, '키'), t(조건 ? '키' : '키')처럼 글자 그대로 적은 키만 본다.
  const calls = [
    /\b(?:t|st|safeT)\(\s*'([^'\n]+)'/g,
    /\btranslate\(\s*[\w.]+\s*,\s*'([^'\n]+)'/g,
    /\b(?:t|st)\(\s*[^()'"`,\n]*\?\s*'([^'\n]+)'\s*:\s*'([^'\n]+)'/g,
  ]
  const missing = new Set<string>()
  let used = 0
  for (const rel of fs.readdirSync(SRC, { recursive: true, encoding: 'utf8' })) {
    if (!/\.tsx?$/.test(rel)) continue
    const src = fs.readFileSync(path.join(SRC, rel), 'utf8')
    for (const re of calls) {
      for (const m of src.matchAll(re)) {
        for (const key of m.slice(1)) {
          used++
          if (!(key in dict)) missing.add(`${key} (${rel})`)
        }
      }
    }
  }
  check(used > 500, `글자 그대로 적은 키 호출 ${used}건`)
  check(missing.size === 0, '부르는 키가 모두 사전에 있다', [...missing])

  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail) process.exit(1)
}

void main()
