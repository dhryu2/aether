/**
 * serverBookmarks — 다른 서버 주소 저장·검증.
 *   실행: npx tsx web/test/serverBookmarks.test.ts
 */
import { BOOKMARK_LIMIT, isCurrentServer, normalizeServerUrl, readBookmarks, removeBookmark, saveBookmark, subscribeBookmarks } from '../src/lib/serverBookmarks'

let pass = 0
let fail = 0
function check(name: string, cond: boolean, detail?: unknown) {
  if (cond) pass++
  else fail++
  console.log(`${cond ? '✅' : '❌'} ${name}${cond || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`)
}

const store = new Map<string, string>()
globalThis.localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
} as Storage
const KEY = 'aether.serverBookmarks'

let changes = 0
subscribeBookmarks(() => changes++)

check('처음은 비어 있다', readBookmarks().length === 0)
check('추가', saveBookmark({ name: ' 책상 ', url: 'https://Desk.Example.test:443/' }) === null)
const first = readBookmarks()[0]
check('정규화와 이름 다듬기', first.url === 'https://desk.example.test' && first.name === '책상', first)
check('바뀌면 알린다', changes === 1)
check('안 바뀌면 같은 배열', readBookmarks() === readBookmarks())
for (const url of ['https://desk.example.test', 'https://DESK.example.test/', 'https://desk.example.test:443?x=1#y']) {
  check(`중복 ${url}`, saveBookmark({ name: '', url }) === 'duplicate')
}
for (const url of ['javascript:alert(1)', 'data:text/html,a', 'file:///repo/alpha', 'https://user:pw@desk.example.test', 'https://user@desk.example.test', 'desk', '']) {
  check(`거절 ${url}`, saveBookmark({ name: 'x', url }) === 'invalid_url')
}
check('이름이 비면 host', saveBookmark({ name: '  ', url: 'http://lab.example.test:8787/app/' }) === null && readBookmarks()[1].name === 'lab.example.test:8787' && readBookmarks()[1].url === 'http://lab.example.test:8787/app')
check('이름 60자', saveBookmark({ id: first.id, name: 'a'.repeat(80), url: first.url }) === null && readBookmarks()[0].name.length === 60)
check('수정이 남의 주소와 겹치면 거절', saveBookmark({ id: first.id, name: 'x', url: 'http://lab.example.test:8787/app' }) === 'duplicate')
check('수정', saveBookmark({ id: first.id, name: '새 이름', url: 'https://new.example.test' }) === null && readBookmarks().length === 2 && readBookmarks()[0].url === 'https://new.example.test')
check('삭제', removeBookmark(first.id) === null && readBookmarks().length === 1)

for (const broken of ['{', '{}', 'null', '"a"', '[null,1,{"id":1}]']) {
  store.set(KEY, broken)
  check(`깨진 저장값 ${broken}`, readBookmarks().length === 0)
}
store.set(KEY, JSON.stringify([
  { id: 'a', name: 'bad', url: 'javascript:alert(1)' },
  { id: 'b', name: 'auth', url: 'https://u:p@desk.example.test' },
  { id: 'c', name: 'ok', url: 'https://desk.example.test/' },
]))
check('저장된 위험 주소는 읽을 때 거른다', readBookmarks().length === 1 && readBookmarks()[0].url === 'https://desk.example.test', readBookmarks())

store.clear()
for (let i = 0; i < BOOKMARK_LIMIT; i++) saveBookmark({ name: '', url: `https://s${i}.example.test` })
check('20개 상한', readBookmarks().length === 20 && saveBookmark({ name: '', url: 'https://over.example.test' }) === 'limit')
check('가득 차도 수정은 된다', saveBookmark({ id: readBookmarks()[0].id, name: 'z', url: readBookmarks()[0].url }) === null)
check('현재 origin', isCurrentServer(normalizeServerUrl('https://desk.example.test:8787/')!, 'https://desk.example.test:8787') && !isCurrentServer('https://desk.example.test', 'https://desk.example.test:8787'))

console.log(`\n${pass} passed, ${fail} failed`)
if (fail) process.exit(1)
