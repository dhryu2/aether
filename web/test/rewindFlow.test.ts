// 「되돌리기」: 확인창의 선택, 파일 복원 여부, 입력창 복원을 저장소 수준에서 본다.
import { api } from '../src/lib/api'
import { drafts } from '../src/lib/drafts'
import { actions, composerTurn, deriveTurn, getState, sessionTurn, withRewindIdle, __caughtUpForTest, __ingestForTest, type ConvoItem } from '../src/lib/store'

let pass = 0
let fail = 0
function eq(name: string, actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) === JSON.stringify(expected)) pass++
  else {
    fail++
    console.log(`  ❌ ${name} — ${JSON.stringify(actual)} ≠ ${JSON.stringify(expected)}`)
  }
}

async function main() {
  const sid = 'rewind-flow-session'
  const events = [
    { seq: 1, ts: 1, kind: 'user_msg', text: 'A 검토해줘' },
    { seq: 2, ts: 2, kind: 'status', status: 'completed' },
  ] as unknown as Parameters<typeof __ingestForTest>[1][]
  for (const ev of events) __ingestForTest(sid, ev)
  // 입력창은 방 id(dm:…)로 자기 몫을 고른다. 실행 id와 다른 방을 둬야 그 어긋남이 드러난다.
  api.listSessions = async () => ({ rooms: [{ id: `dm:${sid}`, kind: 'dm', title: 'R', sourceSessionId: sid, status: 'active' }], sessions: [] }) as unknown as Awaited<ReturnType<typeof api.listSessions>>
  await actions.refreshSessions()
  const images = [{ media_type: 'image/png', data: 'AAAA' }]
  const sent: boolean[] = []
  const keys: (string | undefined)[] = []
  api.rewind = async (_id, _seq, restoreFiles = false, planKey) => {
    sent.push(restoreFiles)
    keys.push(planKey)
    return { restored: [], skipped: [], after: 0, until: 2, idleSeq: 3, hiddenRanges: [{ after: 0, until: 2, messages: 1 }] }
  }

  // 복원할 파일이 있으면 두 선택을 묻고, 쓰던 글이 바뀐다고 알린다.
  api.rewindPreview = async () => ({ restore: ['a.ts'], skipped: [{ path: 'b.bin', reason: 'binary' }], planKey: 'k1' })
  drafts.set(sid, 'typing')
  await actions.requestRewind(sid, 1, { text: 'A 검토해줘', images })
  const asked = getState().dialog
  eq('파일이 있으면 두 번째 선택이 있다', !!asked?.secondary, true)
  eq('안내에 복원할 파일과 쓰던 글 문구가 나온다', asked?.message.includes('a.ts') && asked.message.includes('입력창의 글을 이 글로'), true)
  eq('못 되돌리는 파일은 개수로 나온다', asked?.message.includes('못 되돌리는 파일 1개'), true)
  eq('안내는 두 줄 이하다', (asked?.message.split('\n').length ?? 9) <= 2, true)
  eq('버튼 이름이 되돌리기로 통일된다', [asked?.confirmLabel, asked?.secondary?.label], ['대화만 되돌리기', '파일까지 되돌리기'])
  actions.closeDialog()
  asked?.secondary?.onClick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  eq('대화와 파일을 고르면 파일 복원을 요청한다', sent, [true])
  eq('확인창에서 본 계획의 지문을 함께 보낸다', keys, ['k1'])
  eq('고른 말은 화면에서 사라진다', (getState().convos[sid] ?? []).some((item) => item.seq === 1), false)
  eq('글과 첨부가 입력창으로 돌아온다', [getState().composerFill?.text, getState().composerFill?.images], ['A 검토해줘', images])
  eq('글은 방 id로 입력창에 간다', getState().composerFill?.id, `dm:${sid}`)
  eq('숨긴 구간 요약이 저장소에 남는다', getState().rewound[sid], [{ after: 0, until: 2, messages: 1 }])
  __caughtUpForTest(sid, { contractVersion: 1 })
  eq('hiddenRanges 없는 caught_up은 값을 지우지 않는다', getState().rewound[sid]?.length, 1)
  __caughtUpForTest(sid, { hiddenRanges: [] })
  eq('caught_up이 준 값으로 교체된다', getState().rewound[sid], [])

  // 기록 없는 변경만 있어도 경고는 보인다.
  api.rewindPreview = async () => ({ restore: [], skipped: [], unbacked: ['c.ts', 'd.ts'] })
  await actions.requestRewind(sid, 1, { text: 'A 검토해줘' })
  eq('기록 없는 파일 변경 수를 알린다', getState().dialog?.message.includes('기록되지 않은 파일 변경 2개'), true)
  actions.closeDialog()

  // 스냅샷 되감기는 범위와 한계, 지워질 파일을 알린다.
  api.rewindPreview = async () => ({ restore: ['a.ts', 'n1', 'n2', 'n3', 'n4'], skipped: [], unbacked: [], snapshot: true, removes: ['n1', 'n2', 'n3', 'n4'], branchChanged: { from: 'main', to: 'feature' } })
  await actions.requestRewind(sid, 1, { text: 'A 검토해줘' })
  const snap = getState().dialog?.message ?? ''
  eq('스냅샷 범위와 한계를 알린다', snap.includes('이 메시지 직전 상태로 되돌려요') && snap.includes('.gitignore'), true)
  eq('지워질 파일을 개수와 이름으로 알린다', snap.includes('새로 생긴 파일 4개는 지워요: n1, n2, n3 외 1개'), true)
  eq('브랜치가 바뀌었으면 알린다', snap.includes('main 브랜치였고 지금은 feature 브랜치'), true)
  eq('지울 파일은 되돌릴 파일 목록에서 뺀다', snap.includes('되돌릴 수 있는 파일: a.ts\n'), true)
  eq('파일까지 되돌리기를 고를 수 있다', !!getState().dialog?.secondary, true)
  actions.closeDialog()

  api.rewindPreview = async () => ({ restore: ['a.ts'], skipped: [], unbacked: [], sharedCwd: true })
  await actions.requestRewind(sid, 1, { text: 'A 검토해줘' })
  eq('함께 쓰는 폴더는 승인 기록만 되돌린다고 알린다', getState().dialog?.message.includes('같은 폴더에서 다른 세션도 작업해서'), true)
  actions.closeDialog()

  // 복원할 파일이 없으면 하나만 묻고 파일은 건드리지 않는다.
  api.rewindPreview = async () => ({ restore: [], skipped: [] })
  drafts.set(sid, '')
  await actions.requestRewind(sid, 1, { text: 'A 검토해줘' })
  const plain = getState().dialog
  eq('파일이 없으면 두 번째 선택이 없다', !!plain?.secondary, false)
  eq('파일이 없으면 그대로 남는다고 알린다', plain?.message.includes('파일은 그대로 남아요'), true)
  actions.closeDialog()
  plain?.onConfirm?.()
  await new Promise((resolve) => setTimeout(resolve, 0))
  eq('파일이 없으면 파일 복원을 요청하지 않는다', sent, [true, false])

  // 되돌리는 동안에는 입력이 대기열로 가도록 작업 중으로 본다.
  for (const failing of [false, true]) {
    let release!: () => void
    api.rewind = async () => {
      await new Promise<void>((resolve) => (release = resolve))
      if (failing) throw new Error('boom')
      return { restored: [], skipped: [], after: 0, until: 2, idleSeq: 3 }
    }
    const before = sessionTurn(getState(), sid)
    const running = actions.rewind(sid, 1)
    eq('되감기 중에는 작업 중이다', [sessionTurn(getState(), sid), composerTurn(getState(), sid)], ['operation', 'operation'])
    release()
    await running
    eq(failing ? '실패 뒤 원래 상태로 돌아온다' : '성공 뒤 원래 상태로 돌아온다', [sessionTurn(getState(), sid), sid in getState().rewinding], [before, false])
  }
  const late = [{ seq: 1, ts: 1, kind: 'user_msg', text: '남겨' }, { seq: -1, ts: 1, kind: 'local_user', text: '임시' }, { seq: 5, ts: 5, kind: 'user_msg', text: '대기' }] as unknown as ConvoItem[]
  const ordered = withRewindIdle(late, 4)
  eq('완료는 뒤늦게 온 말보다 앞에 넣는다', ordered.map((item) => item.seq), [1, -1, 4, 5])
  eq('그 뒤의 말은 진행 중이다', deriveTurn(ordered, false), 'running')

  console.log(`\n${fail === 0 ? '✅' : '❌'} rewindFlow: ${pass} PASS / ${fail} FAIL`)
  if (fail) process.exit(1)
}

void main()
