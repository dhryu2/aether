/** 검색 팝업의 최근 세션·최근 검색어·묶음·페이지 병합·다중 강조·위아래 이동 계산 시험. 실행: npx tsx web/test/searchPalette.test.ts */
import {
  addRecentQuery,
  dropRecentQuery,
  groupDeletedRows,
  groupSearchHits,
  hitKey,
  mergeSearchResults,
  openBlockReason,
  recentRooms,
  stepActive,
  uniqueProjectFolders,
} from '../src/lib/searchPalette'
import { hitTerm, hitTerms, type DeletedSessionRow, type SearchHit } from '../src/lib/brain'
import type { WorkspaceRoom } from '../src/lib/types'

let fail = 0
const check = (name: string, ok: boolean) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}`)
  if (!ok) fail++
}

const room = (id: string, extra: Partial<WorkspaceRoom> = {}) => ({ id, ...extra }) as WorkspaceRoom

const rooms = [
  room('old', { lastActivityAt: 10, cwd: '/repo/beta/' }),
  room('input', { lastInputAt: 50, lastActivityAt: 5, cwd: '/repo/alpha' }),
  room('arch', { lastInputAt: 99, archivedAt: 1, cwd: '/repo/alpha' }),
  room('none'),
  room('mid', { lastActivityAt: 30, cwd: '/repo/gamma' }),
]
const ids = (list: WorkspaceRoom[]) => list.map((r) => r.id).join(',')

check('보관 세션을 빼고 최신순', ids(recentRooms(rooms)) === 'input,mid,old,none')
check('limit 적용', ids(recentRooms(rooms, 2)) === 'input,mid')
check('기본 한도 8', recentRooms(Array.from({ length: 12 }, (_, i) => room(`r${i}`, { lastInputAt: i }))).length === 8)
check('원본 순서 유지', rooms[0].id === 'old')

check('아래로 이동', stepActive(0, 1, 3) === 1)
check('끝에서 처음으로', stepActive(2, 1, 3) === 0)
check('처음에서 위로 끝으로', stepActive(0, -1, 3) === 2)
check('행이 없으면 -1', stepActive(0, 1, 0) === -1)

check('목록에 없으면 missing', openBlockReason(undefined) === 'missing')
check('손상이면 corrupted', openBlockReason(room('x', { status: 'corrupted' })) === 'corrupted')
check('정상이면 null', openBlockReason(room('x')) === null)

const row = (id: number, role: string) => ({ id, role }) as DeletedSessionRow
const shape = (rs: DeletedSessionRow[]) => groupDeletedRows(rs).map((g) => (g.kind === 'talk' ? `t${g.row.id}` : `T${g.key}x${g.rows.length}`)).join(',')
check('연속 tool 3개는 한 묶음', shape([row(1, 'user'), row(2, 'tool'), row(3, 'tool'), row(4, 'tool'), row(5, 'assistant')]) === 't1,T2x3,t5')
check('말이 끼면 묶음이 끊긴다', shape([row(1, 'tool'), row(2, 'assistant'), row(3, 'tool')]) === 'T1x1,t2,T3x1')
check('맨 앞과 끝 tool', shape([row(1, 'tool'), row(2, 'tool'), row(3, 'user'), row(4, 'tool')]) === 'T1x2,t3,T4x1')
check('빈 목록', shape([]) === '')

const hit = (snippet: string, extra: Partial<SearchHit> = {}) => ({ id: 1, sessionId: 's1', snippet, ...extra }) as SearchHit
check('강조 낱말을 돌려준다', hitTerm(hit('앞 \u0001찾는말\u0002 뒤')) === '찾는말')
check('강조가 없으면 undefined', hitTerm(hit('그냥 글')) === undefined)
check('공백뿐인 강조는 undefined', hitTerm(hit('a\u0001 \u0002b')) === undefined)

// 다중 검색어 추출
const multi = hitTerms(hit('앞 \u0001alpha\u0002 중간 \u0001beta\u0002 뒤'), 'alpha "exact phrase" gamma OR a')
check('다중 강조 + 구문·낱말 추출(긴 것 우선, 불리언/1글자 제외)', multi.join('|') === 'exact phrase|alpha|gamma|beta')

// 묶음 & 중복 제거 병합
const h1 = hit('a', { sessionId: 's1', id: 100 })
const h2 = hit('b', { sessionId: 's2', id: 200 })
const h3 = hit('c', { sessionId: 's1', id: 300 })
const grouped = groupSearchHits([h1, h2, h3])
check('세션 묶음 순 평탄화', grouped.flat.map((x) => `${x.sessionId}:${x.id}`).join(',') === 's1:100,s1:300,s2:200')
const merged = mergeSearchResults([h1, h2], [h2, h3])
check('더 보기 병합 시 중복 제거', merged.length === 3 && merged.map(hitKey).join(',') === [h1, h2, h3].map(hitKey).join(','))

// 최근 검색어 순수 계산
let rq = addRecentQuery([], '배포')
rq = addRecentQuery(rq, '검색 UI')
rq = addRecentQuery(rq, '배포')
check('최근 검색어 중복 제거·최신 앞 배치', rq.join(',') === '배포,검색 UI')
check('1글자는 최근 검색어에 넣지 않는다', addRecentQuery(rq, 'a').length === 2)
check('최근 검색어 개별 삭제', dropRecentQuery(rq, '배포').join(',') === '검색 UI')

// 프로젝트 폴더 목록
const projs = uniqueProjectFolders(rooms)
check('프로젝트 폴더 끝 슬래시 정규화·중복 제거·이름순', projs.map((p) => `${p.name}:${p.path}`).join(',') === 'alpha:/repo/alpha,beta:/repo/beta,gamma:/repo/gamma')

process.exit(fail ? 1 : 0)
