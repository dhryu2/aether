import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSearchQuery, searchRequestUrl } from '../src/lib/searchFilters'

let pass = 0
let fail = 0
function check(cond: boolean, name: string, detail?: unknown) {
  console.log(`  ${cond ? '✅' : '❌'} ${name}${cond || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`)
  if (cond) pass++; else fail++
}

const url = searchRequestUrl({
  q: 'x',
  fromTs: 10,
  toTs: 20,
  role: 'assistant',
  projectCwd: '/repo/alpha',
  status: 'archived',
  limit: 30,
  offset: 30,
})
check(url.includes('q=x'), 'url q')
check(url.includes('fromTs=10'), 'url fromTs')
check(url.includes('toTs=20'), 'url toTs')
check(url.includes('role=assistant'), 'url role')
check(url.includes('projectCwd=%2Frepo%2Falpha'), 'url projectCwd')
check(url.includes('status=archived'), 'url status')
check(url.includes('limit=30') && url.includes('offset=30'), 'url limit·offset')

const empty = searchRequestUrl({ q: 'only', role: 'all', status: 'all', offset: 0 })
check(!empty.includes('fromTs=') && !empty.includes('toTs='), '빈 기간 키 없음')
check(!empty.includes('role=') && !empty.includes('status=') && !empty.includes('offset='), '기본 필터 키 없음')

const built = buildSearchQuery({ q: 'a', chatOnly: true })
check(built.q === 'a' && built.chatOnly === '1', 'build q·chatOnly')

const toolBuilt = buildSearchQuery({ q: 'a', chatOnly: true, role: 'tool' })
check(toolBuilt.role === 'tool' && toolBuilt.chatOnly === undefined, 'role=tool이면 chatOnly 제외')

const root = path.dirname(fileURLToPath(import.meta.url))
const store = fs.readFileSync(path.join(root, '../src/lib/store.ts'), 'utf8')
check(store.includes('searchRequestUrl('), 'store searchRequestUrl(')
check(!/_\s*=\s*searchRequestUrl\(/.test(store), 'searchRequestUrl 결과 버림 없음')
check(/fetch\(\s*url/.test(store) || /fetch\(\s*searchRequestUrl/.test(store), 'searchRequestUrl→fetch')

const palette = fs.readFileSync(path.join(root, '../src/components/brain/SearchPalette.tsx'), 'utf8')
check(palette.includes('data-search-period'), 'SearchPalette data-search-period')
check(palette.includes('data-search-role') && palette.includes('data-search-status'), 'SearchPalette role·status 필터')
check(palette.includes('data-search-include-tools'), 'SearchPalette 도구 포함 토글')
check(palette.includes('data-search-close'), 'SearchPalette 명시적 닫기 버튼')
check(palette.includes('setSearchFilters'), 'SearchPalette setSearchFilters 연결')

console.log(`\n${fail === 0 ? '✅' : '❌'} searchFilters: ${pass} PASS / ${fail} FAIL`)
process.exit(fail === 0 ? 0 : 1)
