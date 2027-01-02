// 입력(컴포저) 문자열 — Composer.tsx, FindBar.tsx, lib/drafts.ts.
import type { Dict } from './types'

export const composer: Dict = {
  // 첨부 안내
  'composer.attachNote.rejected': { ko: '첨부하지 못한 파일이 있어요', en: "Some files couldn't be attached" },
  'composer.attachNote.reason.type': { ko: '지원하지 않는 형식이에요. 이미지, PDF, 텍스트 파일만 첨부할 수 있어요', en: 'Unsupported type. Only images, PDFs, and text files are supported.' },
  'composer.attachNote.reason.size': { ko: '파일이 너무 커요', en: 'File is too large' },
  'composer.attachNote.reason.read': { ko: '파일을 열지 못했어요', en: "Couldn't open the file" },
  'composer.attachNote.more': { ko: '외 {n}개', en: 'and {n} more' },
  'composer.attachNote.overflow': { ko: '첨부는 최대 {max}개까지 가능해요', en: 'Up to {max} attachments' },

  // 뒤 작업 띠(BackgroundTasksStrip.tsx)
  'composer.autoResume.next': { ko: '다음 시도 {time}', en: 'Next try {time}' },
  'composer.autoResume.gaveUp': { ko: '자동 재개를 3번 시도했지만 실패했어요. 확인이 필요해요', en: 'Auto-resume failed after 3 attempts. Please check.' },
  'composer.autoResume.sendNow': { ko: '지금 보내기', en: 'Send now' },
  'composer.autoResume.edit': { ko: '시간과 메시지 변경', en: 'Change time & message' },
  'composer.autoResume.restartCut': { ko: '서버 재시작으로 작업이 끊겼어요', en: 'The server restarted and this task was cut off' },
  'composer.autoResume.continue': { ko: '이어서 진행', en: 'Continue' },
  'composer.autoResume.cancel': { ko: '취소', en: 'Cancel' },
  'composer.autoResume.save': { ko: '저장', en: 'Save' },
  'composer.autoResume.close': { ko: '닫기', en: 'Close' },
  'composer.autoResume.timeLabel': { ko: '시간', en: 'Time' },
  'composer.autoResume.textLabel': { ko: '보낼 메시지', en: 'Message to send' },
  'composer.autoResume.handoff': { ko: '다른 AI로 넘기기', en: 'Hand off to another AI' },
  'composer.autoResume.handoffAction': { ko: '인계서 쓰기', en: 'Write handoff' },
  'composer.autoResume.editTime': { ko: '시간 변경', en: 'Change time' },
  'composer.autoResume.failed': { ko: '저장하지 못했어요', en: 'Could not save' },
  'composer.time.pick': { ko: '시간 선택', en: 'Choose time' },
  'composer.time.am': { ko: '오전', en: 'AM' },
  'composer.time.pm': { ko: '오후', en: 'PM' },
  'composer.time.value': { ko: '{half} {time}', en: '{time} {half}' },
  'composer.time.hour': { ko: '시', en: 'Hour' },
  'composer.time.minute': { ko: '분', en: 'Minute' },
  'composer.time.today': { ko: '오늘', en: 'Today' },
  'composer.time.tomorrow': { ko: '내일', en: 'Tomorrow' },
  'composer.time.done': { ko: '완료', en: 'Done' },
  'composer.schedule.title': { ko: '예약 전송', en: 'Schedule message' },
  'composer.schedule.scheduledAt': { ko: '예약 전송 {time}', en: 'Scheduled {time}' },
  'composer.schedule.hint': { ko: '정한 시각에 메시지를 자동으로 보내요', en: 'Send a message automatically at a chosen time' },
  'composer.schedule.sendSub': { ko: '정한 시각에 자동으로 보내요', en: 'Send automatically at a chosen time' },
  'composer.schedule.submit': { ko: '예약', en: 'Schedule' },
  'composer.schedule.textPlaceholder': { ko: '보낼 메시지를 입력하세요', en: 'Enter a message to send' },
  'composer.background.summary': { ko: '백그라운드 작업 {n}개 진행 중', en: '{n} task(s) running in the background' },
  'composer.background.running': { ko: '진행 중', en: 'Running' },
  'composer.background.kind.agent': { ko: '서브에이전트', en: 'Sub-agent' },
  'composer.background.kind.command': { ko: '명령', en: 'Command' },
  'composer.background.kind.other': { ko: '작업', en: 'Task' },
  'composer.background.stopAll': { ko: '모두 중지', en: 'Stop all' },
  'composer.background.stopAllLabel': { ko: '백그라운드 작업 모두 중지', en: 'Stop all background tasks' },
  'composer.background.stopOne': { ko: '중지', en: 'Stop' },
  'composer.background.stopping': { ko: '중지 중…', en: 'Stopping…' },
  'composer.background.stopOneLabel': { ko: '이 작업 중지: {desc}', en: 'Stop this task: {desc}' },
  'composer.background.announce.more': { ko: '백그라운드 작업 {n}개가 진행 중이에요.', en: '{n} tasks are running in the background.' },
  'composer.background.announce.less': { ko: '백그라운드 작업 하나가 끝났어요. 남은 작업은 {n}개예요.', en: 'A background task finished. {n} remaining.' },
  'composer.background.announce.none': { ko: '백그라운드 작업이 모두 끝났어요.', en: 'All background tasks have finished.' },

  // 승인 Y/N 퀵바
  'composer.permission.waiting': { ko: '승인 대기', en: 'Awaiting approval' },
  'composer.permission.deny': { ko: '거부', en: 'Deny' },
  'composer.permission.review': { ko: '카드 보기', en: 'View card' },

  // 첨부 미리보기
  'composer.attach.previewAlt': { ko: '첨부 미리보기', en: 'Attachment preview' },
  'composer.attach.remove': { ko: '첨부 제거', en: 'Remove attachment' },
  'composer.attach.converting': { ko: '변환 중', en: 'Converting' },
  'composer.attach.reading': { ko: '읽는 중', en: 'Reading' },
  'composer.attach.cancel': { ko: '첨부 취소', en: 'Cancel attachment' },
  'composer.attach.text': { ko: '텍스트', en: 'Text' },
  'composer.attach.expand': { ko: '입력칸에 펼치기', en: 'Expand into input' },
  'composer.attach.pastedName': { ko: '붙여넣은 텍스트.txt', en: 'Pasted text.txt' },
  'composer.attach.dropHere': { ko: '여기에 놓아 첨부', en: 'Drop to attach' },
  'composer.attach.pasteTooLarge': { ko: '붙여넣은 텍스트가 너무 길어요 (최대 256KB)', en: 'The pasted text is too long (256KB max)' },

  // 중단(Stop) 버튼
  'composer.interrupt.aria': { ko: '중단', en: 'Stop' },
  'composer.interrupt.stopping': { ko: '응답 중단 중…', en: 'Stopping response…' },
  // Esc를 한 번 눌러 무장된 상태 — 버튼이 "ESC"로 바뀌어 다음 한 번이 무엇을 할지 알린다.
  'composer.interrupt.armedAria': { ko: 'Esc를 한 번 더 누르면 중단돼요', en: 'Press Esc again to stop' },

  // ＋ 메뉴 — 파일 첨부
  'composer.plus.aria': { ko: '첨부 메뉴', en: 'Attachment menu' },
  'composer.plus.title': { ko: '파일 첨부', en: 'Attach a file' },
  'composer.attachButton.aria': { ko: '파일 첨부', en: 'Attach file' },
  'composer.plus.attachHint': { ko: '이미지, PDF, 텍스트 파일', en: 'Images, PDF, text files' },
  'composer.plus.browseLabel': { ko: '파일 보기', en: 'View files' },
  'composer.plus.browseHint': { ko: '작업 폴더의 파일을 읽기 전용으로 열어요', en: 'Open files in the working folder, read-only' },

  // 전송 버튼
  'composer.send.aria': { ko: '전송', en: 'Send' },
  'composer.send.branch': { ko: '전송 방식', en: 'How to send' },
  'composer.send.plain': { ko: '보내기', en: 'Send' },
  'composer.send.brief': { ko: '브리프로 보내기', en: 'Send as a brief' },
  'composer.send.briefSub': { ko: '확인할 사항을 먼저 정리해 묻고 진행해요', en: 'Lists what to confirm, asks, then proceeds' },
  'composer.send.more': { ko: '길게 누르거나 우클릭하면 브리프나 예약 전송을 고를 수 있어요', en: 'Press and hold, or right-click, to send as a brief or schedule' },
  'composer.brief.chip': { ko: '브리프', en: 'Brief' },
  'composer.brief.off': { ko: '브리프 모드 끄기', en: 'Turn off brief mode' },
  'composer.slash.brief': { ko: '브리프 만들기', en: 'Make a brief' },
  'composer.slash.list': { ko: '슬래시 명령', en: 'Slash commands' },
  'composer.mention.list': { ko: '파일', en: 'Files' },

  // placeholder
  'composer.placeholder.loading': { ko: '대화를 불러오는 중…', en: 'Loading conversation…' },
  'composer.placeholder.queueShort': { ko: '대기열에 추가…', en: 'Add to queue…' },
  'composer.placeholder.messageShort': { ko: '메시지를 입력하세요', en: 'Type a message…' },
  'composer.placeholder.requiresAction': { ko: '위 카드에 답하세요. 메시지를 입력하면 대기열에 추가돼요', en: 'Respond to the card above, or type to queue…' },
  'composer.placeholder.running': { ko: '메시지를 입력하세요. 지금 응답이 끝나면 자동으로 전송돼요', en: 'Type a message. Sending queues it and it goes out after this turn' },
  'composer.placeholder.operation': { ko: '명령 실행 중이에요. 보낸 메시지는 끝난 뒤 자동으로 전송돼요', en: 'A command is running. Sending queues it and it goes out when the command finishes' },
  'composer.placeholder.idle': {
    ko: '메시지를 입력하세요 (Enter 전송 · Shift+Enter 줄바꿈 · ``` 코드 블록 · / 명령)',
    en: 'Type a message… (Enter to send · Shift+Enter for newline · ``` for code block · / for commands)',
  },
  'composer.mic.aria': { ko: '음성 입력', en: 'Dictate' },
  'composer.mic.title': {
    ko: '음성으로 입력해요. Chrome은 음성을 Google 서버로 보낼 수 있어요. Aether 서버로는 보내지 않아요.',
    en: 'Use voice input. Chrome may send audio to Google. It is not sent to the Aether server.',
  },
  'composer.mic.stop': { ko: '음성 입력 중지', en: 'Stop dictation' },
  'composer.mic.error.denied': { ko: '마이크 사용이 허용되지 않았어요. 브라우저 설정에서 허용해 주세요.', en: 'Microphone access is blocked. Allow it in your browser settings.' },
  'composer.mic.error.noMic': { ko: '마이크를 찾지 못했어요. 연결을 확인해 주세요.', en: 'No microphone found. Check that one is connected.' },
  'composer.mic.error.network': { ko: '네트워크 문제로 음성을 인식하지 못했어요.', en: 'Speech recognition failed because of a network problem.' },
  'composer.mic.error.failed': { ko: '음성 입력을 시작하지 못했어요. 다시 눌러 주세요.', en: 'Could not use dictation. Try again.' },

  // 입력창 안의 코드 상자. plain은 언어를 안 적었을 때의 표시라 번역하지 않는다.
  'composer.code.collapse': { ko: '접기', en: 'Collapse' },
  'composer.code.expand': { ko: '펼치기', en: 'Expand' },
  'composer.code.copy': { ko: '복사', en: 'Copy' },
  'composer.code.copied': { ko: '복사됨', en: 'Copied' },

  // FindBar(세션 내 찾기)
  'composer.findBar.placeholder': { ko: '이 세션에서 찾기…', en: 'Find in this session…' },
  'composer.findBar.noResults': { ko: '결과 없음', en: 'No results' },
  'composer.findBar.prev': { ko: '이전', en: 'Previous' },
  'composer.findBar.next': { ko: '다음', en: 'Next' },
  'composer.findBar.close': { ko: '닫기', en: 'Close' },

  // 좁은 칸·모바일 요약 칩
  'composer.summary.title': { ko: '모델 · 강도 · 권한 설정', en: 'Model, effort & permission' },
  'composer.summary.model': { ko: '모델', en: 'Model' },
  'composer.summary.effort': { ko: '추론 강도', en: 'Reasoning effort' },
  'composer.summary.permission': { ko: '권한 모드', en: 'Permission mode' },
}
