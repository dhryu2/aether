/** 검색 팝업의 최근 세션 고르기와 위아래 이동 계산 시험. 실행: npx tsx web/test/searchPalette.test.ts */
import { groupDeletedRows, openBlockReason, recentRooms, stepActive } from '../src/lib/searchPalette'
import { hitTerm, type DeletedSessionRow, type SearchHit } from '../src/lib/brain'
import type { WorkspaceRoom } from '../src/lib/types'

let fail = 0
const check = (name: string, ok: boolean) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}`)
  if (!ok) fail++
}

const room = (id: string, extra: Partial<WorkspaceRoom> = {}) => ({ id, ...extra }) as WorkspaceRoom

const rooms = [
  room('old', { lastActivityAt: 10 }),
  room('input', { lastInputAt: 50, lastActivityAt: 5 }),
  room('arch', { lastInputAt: 99, archivedAt: 1 }),
  room('none'),
  room('mid', { lastActivityAt: 30 }),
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

const hit = (snippet: string) => ({ snippet }) as SearchHit
check('강조 낱말을 돌려준다', hitTerm(hit('앞 \u0001찾는말\u0002 뒤')) === '찾는말')
check('강조가 없으면 undefined', hitTerm(hit('그냥 글')) === undefined)
check('공백뿐인 강조는 undefined', hitTerm(hit('a\u0001 \u0002b')) === undefined)

process.exit(fail ? 1 : 0)
