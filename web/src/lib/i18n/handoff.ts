// 새 세션으로 넘기기 문자열 — HandoffSheet.tsx, WorkMenu.tsx, PaneMenu.tsx, Sidebar.tsx, Composer.tsx, Bubbles.tsx, store.ts.
import type { Dict } from './types'

export const handoff: Dict = {
  // 메뉴
  'handoff.menu.item': { ko: '새 세션으로 넘기기…', en: 'Hand off to a new session…' },
  'handoff.menu.busy': { ko: '작업 중이라 지금은 넘길 수 없어요', en: 'Working now, so it cannot be handed off yet' },
  'handoff.review.menuItem': { ko: '검토 요청…', en: 'Ask for a review…' },
  'handoff.review.busy': { ko: '작업 중이라 지금은 요청할 수 없어요', en: "Working now, so a review can't start yet" },
  'handoff.review.button': { ko: '검토 요청', en: 'Ask for a review' },
  'handoff.review.changesButton': { ko: '다른 AI에게 검토 맡기기', en: 'Ask another AI to review' },
  'handoff.review.title': { ko: '검토 요청', en: 'Ask for a review' },
  'handoff.review.ai': { ko: '검토할 AI', en: 'Reviewing AI' },
  'handoff.review.current': { ko: '현재 AI', en: 'current' },
  'handoff.review.note': { ko: '같은 작업 폴더에 수동 권한의 새 세션이 열려요. 검토 요청 메시지가 입력창에 채워지니 확인 후 보내세요.', en: 'A new session opens in the same working folder with manual permissions. The review request goes into the input box, so check it and send.' },
  'handoff.review.submit': { ko: '세션 만들기', en: 'Create session' },
  'handoff.review.error': { ko: '검토 요청을 만들지 못했어요: {error}', en: "Couldn't ask for a review: {error}" },
  'handoff.menu.inProgress': { ko: '이미 넘기는 중이에요', en: 'A handoff is already in progress' },
  'handoff.menu.cancel': { ko: '넘기기 취소', en: 'Cancel handoff' },
  'handoff.menu.showResult': { ko: '넘기기 결과 열기', en: 'Open handoff result' },
  'handoff.menu.openPrev': { ko: '이전 세션 열기', en: 'Open previous session' },
  'handoff.menu.openNext': { ko: '다음 세션 열기', en: 'Open next session' },

  // 창
  'handoff.title': { ko: '새 세션으로 넘기기', en: 'Hand off to a new session' },
  'handoff.focus.label': { ko: '다음에 할 일 (선택)', en: 'What to do next (optional)' },
  'handoff.focus.placeholder': { ko: '비워 두면 AI가 대화를 보고 정해요. 결정할 것이 있으면 대화에서 먼저 물어봐요', en: 'Leave it empty and the AI decides from the conversation. If something needs your decision, it asks in the conversation first' },
  'handoff.focus.placeholderRecord': { ko: '새 세션에서 할 일을 적으면 초안 맨 위에 들어가요', en: 'What you write here goes at the top of the draft' },
  // 한도에 막힌 세션
  'handoff.limit.label': { ko: '사용 한도에 막혀 있어요', en: 'The usage limit is blocking this session' },
  'handoff.limit.now': { ko: '기다리지 않고 바로', en: "Now (don't wait)" },
  'handoff.limit.wait': { ko: '리셋까지 기다리기', en: 'Wait for the reset' },
  'handoff.limit.nowNote': { ko: '막힌 AI를 부르지 않고 대화 기록으로 초안을 만들어 바로 넘겨요. 이 세션의 자동 이어 가기 예약은 취소돼요.', en: 'Hands off right away with a draft made from the conversation record, without calling the blocked AI. The scheduled auto-continue for this session is canceled.' },
  'handoff.limit.copyNote': { ko: '막힌 AI를 부르지 않고 대화 기록으로 복사할 글을 바로 만들어요.', en: 'Builds the copyable handoff text from the conversation history right away, without calling the blocked AI.' },
  'handoff.limit.waitNote': { ko: '한도가 풀리면 이 AI가 인계서를 쓰고 같은 AI의 새 세션을 만들어요.', en: 'When the limit lifts, this AI writes the handoff and a new session opens with the same AI.' },
  'handoff.decisions': { ko: '이 세션에서 직접 답한 결정 {n}건도 인계서에 함께 들어가요', en: 'The handoff also includes {n} decisions you made in this session' },
  'handoff.to.label': { ko: '대상', en: 'Destination' },
  'handoff.to.same': { ko: '같은 AI · 같은 폴더', en: 'Same AI · same folder' },
  'handoff.to.copyOnly': { ko: '다른 컴퓨터에서 사용 (복사만)', en: 'Use on another computer (copy only)' },
  'handoff.to.copyOnlyNote': { ko: '새 세션을 만들지 않고 인계 내용만 표시해요', en: 'No new session is made. You only get the handoff text' },
  'handoff.to.ai': { ko: 'AI', en: 'AI' },
  'handoff.to.sameAi': { ko: '같은 AI', en: 'Same AI' },
  'handoff.to.folder': { ko: '폴더', en: 'Folder' },
  'handoff.to.originalFolder': { ko: '원본 폴더에서 계속 진행해요', en: 'Continues in the original folder' },
  'handoff.copyDirty': {
    ko: '이 세션의 복사본에 원본 폴더에 반영하지 않은 변경이 있어요. 새 세션은 원본 폴더에서 시작하므로 먼저 반영하세요. 넘기기는 막지 않아요.',
    en: 'This session’s copy has changes not yet applied to the original folder. The new session starts in the original folder, so apply them first. The handoff is not blocked.',
  },
  'handoff.cancel': { ko: '취소', en: 'Cancel' },
  'handoff.submit': { ko: '넘기기', en: 'Hand off' },
  'handoff.error': { ko: '넘기지 못했어요: {error}', en: 'Could not hand off: {error}' },

  // 한도 대기
  'handoff.waiting.title': { ko: '한도가 풀리면 인계서를 써요', en: 'The handoff will be written when the limit lifts' },
  'handoff.waiting.body': { ko: '지금은 사용 한도에 막혀 있어요. 풀리는 시간에 자동으로 이어서 새 세션을 만들어요. 입력창 위 막대에서 시간을 바꾸거나 취소할 수 있어요.', en: 'The usage limit is blocking this session right now. At the reset time, it continues automatically and creates the new session. You can change the time or cancel from the bar above the input.' },
  'handoff.waiting.ok': { ko: '확인', en: 'OK' },

  // 결과(복사)
  'handoff.result.title': { ko: '인계서', en: 'Handoff' },
  'handoff.result.label': { ko: '인계 내용', en: 'Handoff text' },
  'handoff.result.copy': { ko: '복사', en: 'Copy' },
  'handoff.result.copied': { ko: '복사됨', en: 'Copied' },
  'handoff.result.copyFailed': { ko: '복사하지 못했어요. 내용을 직접 선택해 복사하세요', en: 'Could not copy. Select the text and copy it yourself' },
  'handoff.result.close': { ko: '닫기', en: 'Close' },
  'handoff.result.loading': { ko: '불러오는 중', en: 'Loading' },
  'handoff.result.failed': { ko: '불러오지 못했어요: {error}', en: 'Could not load: {error}' },
  'handoff.result.skeleton': { ko: 'AI가 인계서를 쓰지 못해 Aether가 대화 기록으로 초안을 만들었어요', en: 'The AI could not write the handoff, so Aether created a draft from the conversation history' },

  // 알림
  'handoff.toast.waiting': { ko: '한도가 풀리면 인계서를 써요', en: 'The handoff will be written when the limit lifts' },
  'handoff.toast.asking': { ko: '넘기기 전에 확인할 것이 있어요', en: 'There is something to confirm before the handoff' },
  'handoff.toast.stopped': { ko: '넘기기를 취소했어요. 새 세션은 만들지 않았어요', en: 'Handoff stopped. No new session was made' },
  'handoff.toast.swapped': { ko: '새 세션으로 넘겼어요. 인계서를 확인하고 보내세요', en: 'Handed off to a new session. Check the handoff and send it' },
  'handoff.toast.ready': { ko: '새 세션이 준비됐어요', en: 'The new session is ready' },
  'handoff.toast.open': { ko: '열기', en: 'Open' },

  // 입력창 위 안내 줄
  'handoff.note.model': { ko: '이전 세션에서 작성한 인계서예요. 확인 후 보내세요', en: 'This handoff was written in the previous session. Check it, then send' },
  'handoff.note.skeleton': { ko: 'AI가 인계서를 작성하지 못해 Aether가 대화 기록으로 초안을 만들었어요. 확인 후 보내 주세요', en: 'The AI could not write the handoff, so Aether created a draft from the conversation history. Check it, then send' },
  'handoff.note.review': { ko: '이전 세션의 작업 검토 요청이에요. 확인 후 보내세요', en: "This asks for a review of the previous session's work. Check it and send." },
  'handoff.note.open': { ko: '이전 세션 열기', en: 'Open previous session' },

  // 대화 속 접힌 카드
  'handoff.card.title': { ko: '이전 세션에서 넘겨받음', en: 'Handed over from the previous session' },
  'handoff.card.open': { ko: '이전 세션 열기', en: 'Open previous session' },
}
