// 메시지 스트림 렌더링 문자열 — components/stream/**, Markdown.tsx, UnifiedDiff.tsx.
import type { Dict } from './types'

export const stream: Dict = {
  'stream.contractRefresh.required': { ko: '화면과 서버 버전이 맞지 않아요. 새로고침해 주세요.', en: 'Refresh required. This screen is incompatible with the server.' },
  'stream.contractRefresh.remote': { ko: '원격 서버와 버전이 맞지 않아요. 두 서버의 Aether 버전을 맞춰 주세요.', en: 'The remote server runs a different version. Update both Aether servers to the same version.' },

  // 레이트리밋 타입 라벨
  'stream.rateLimit.fiveHour': { ko: '5시간 한도', en: '5-hour limit' },
  'stream.rateLimit.sevenDay': { ko: '7일 한도', en: '7-day limit' },
  'stream.rateLimit.sevenDayOpus': { ko: '7일 Opus 한도', en: '7-day Opus limit' },
  'stream.rateLimit.sevenDaySonnet': { ko: '7일 Sonnet 한도', en: '7-day Sonnet limit' },
  'stream.rateLimit.sevenDayOauthApps': { ko: '7일 연동 앱 한도', en: '7-day connected-apps limit' },
  'stream.rateLimit.overage': { ko: '추가 사용량', en: 'Overage' },
  'stream.rateLimit.default': { ko: '사용 한도', en: 'Usage limit' },
  // 이름 없이 길이만 알려주는 서비스의 창 라벨(8h) — "최근 7일 한도"처럼 부른다.
  'stream.rateLimit.lastDays': { ko: '최근 {n}일 한도', en: 'Last {n} days' },
  'stream.rateLimit.lastHours': { ko: '최근 {n}시간 한도', en: 'Last {n} hours' },
  'stream.rateLimit.lastMinutes': { ko: '최근 {n}분 한도', en: 'Last {n} minutes' },
  'stream.rateLimit.rejected': {
    ko: '사용 한도 도달 ({meta}). 잠시 후 다시 시도하거나 /model로 더 가벼운 모델로 바꾸세요.',
    en: 'Rate limit reached ({meta}). Retry shortly or switch to a lighter model with /model.',
  },

  // 리셋 시각
  'stream.reset.minutes': { ko: '~{min}분 후 초기화', en: 'Resets in ~{min}m' },
  'stream.reset.at': { ko: '{date} 초기화', en: 'Resets {date}' },

  // notice 배너
  'stream.notice.modelChanged': { ko: '모델을 {detail}(으)로 변경했어요. 다음 응답부터 적용돼요', en: 'Model changed to {detail}. Applies from the next response' },
  'stream.notice.effortChanged': { ko: 'Effort를 {detail}(으)로 변경했어요. 다음 응답부터 적용돼요', en: 'Effort changed to {detail}. Applies from the next response' },
  'stream.notice.permissionChanged': { ko: '권한 모드를 {mode}(으)로 바꿨어요', en: 'Permission mode set to {mode}' },
  'stream.notice.permissionDeferred': {
    ko: '권한 모드를 {mode}(으)로 바꿨어요. 다음 응답부터 적용돼요. 진행 중인 응답은 이전 권한으로 끝까지 실행돼요. 바로 막으려면 중단하세요',
    en: 'Permission mode set to {mode}. Applies from the next response. The response in progress keeps its previous permissions; stop it to block actions immediately.',
  },
  'stream.notice.stopped': { ko: '응답을 중단했어요', en: 'Stopped. The in-progress turn was halted' },
  // provider 이름은 세션의 provider에서 온다(8d-3 ④). 서버가 보낸 detail이 있으면 그쪽이 우선이라 이건 폴백 문구다.
  'stream.notice.authExpired': { ko: '{provider} 로그인이 만료됐어요. 터미널에서 {provider} 프로그램을 실행해 다시 로그인해 주세요.', en: '{provider} authentication has expired. Run the {provider} program in a terminal and log in again.' },
  'stream.notice.openServerTerminal': { ko: '서버 터미널 열기', en: 'Open server terminal' },
  'stream.notice.resumed': { ko: '이전 대화를 이어서 재개했어요.', en: 'Resumed the previous conversation.' },
  'stream.notice.terminalStarted': { ko: '터미널 화면으로 전환했어요.', en: 'Switched to the terminal view.' },
  'stream.notice.terminalEnded': { ko: '터미널 화면을 닫았어요.', en: 'Closed the terminal view.' },
  'stream.notice.workspaceSetup': { ko: '복사본 준비를 마쳤어요.', en: 'The copy is ready.' },
  'stream.notice.workspaceSetupFailed': { ko: '복사본 준비를 끝내지 못했어요.', en: "The copy setup didn't finish." },
  'stream.notice.newSession': { ko: '새로 시작해요.', en: 'Starting a new session.' },
  'stream.notice.crashed': { ko: '세션이 비정상 종료됐어요.', en: 'The session terminated unexpectedly.' },
  'stream.notice.interrupted': {
    ko: '서버 재시작이나 오류로 응답이 중단됐어요. 메시지를 보내면 이어서 진행해요',
    en: 'The in-progress turn was interrupted (backend restart/crash). Send a message to continue.',
  },
  'stream.notice.compacted': { ko: '대화 기록을 압축했어요.', en: 'Compacted the conversation history.' },
  'stream.notice.modelFallback': {
    ko: '{original} 안전장치가 응답을 차단해 {fallback}(으)로 자동 전환됐어요{cat}. 일반 코딩이나 보안 작업도 잘못 차단될 수 있어요. 되돌리려면 모델 메뉴에서 다시 선택하세요.',
    en: '{original} safety guardrails blocked the response, so it auto-switched to {fallback}{cat}. Normal coding or security work may also be blocked by mistake. Reselect it in the model menu to revert.',
  },
  'stream.notice.modelFallbackCategory': { ko: ' (분류: {cat})', en: ' (category: {cat})' },

  // 재시도 인디케이터
  'stream.retry.overloaded': { ko: '서버 과부하로 재시도 중', en: 'Retrying due to server overload' },
  'stream.retry.error': { ko: '재시도 중 ({error})', en: 'Retrying ({error})' },
  'stream.retry.progress': { ko: '{text} ({attempt}/{max})', en: '{text} ({attempt}/{max})' },

  // 빈 세션 히어로
  'stream.emptyHero.newName': { ko: '새 세션', en: 'New session' },

  // 맨 아래로 버튼
  'stream.scrollBottom': { ko: '맨 아래로', en: 'Scroll to bottom' },

  // 첨부(이미지·문서)
  'stream.attachment.imageEphemeral': { ko: '이 이미지는 저장되지 않아 보낸 화면에서만 볼 수 있어요', en: 'This image is not persisted to disk (shown live only at send time).' },
  'stream.attachment.imageLabel': { ko: '이미지 (저장 안 됨)', en: 'Image (not persisted)' },
  'stream.attachment.imageAlt': { ko: '첨부 이미지', en: 'Attached image' },
  'stream.attachment.docEphemeral': { ko: '이 문서는 저장되지 않아 보낸 화면에서만 볼 수 있어요', en: 'This document is not persisted to disk (shown live only at send time).' },
  'stream.attachment.docLabel': { ko: 'PDF (저장 안 됨)', en: 'PDF · not persisted' },
  'stream.attachment.pdf': { ko: 'PDF', en: 'PDF' },
  'stream.attachment.zoomImage': { ko: '이미지 크게 보기', en: 'View image' },
  'stream.attachment.prev': { ko: '이전 이미지', en: 'Previous image' },
  'stream.attachment.next': { ko: '다음 이미지', en: 'Next image' },
  'stream.attachment.zoomIn': { ko: '확대', en: 'Zoom in' },
  'stream.attachment.zoomOut': { ko: '축소', en: 'Zoom out' },
  'stream.attachment.zoomReset': { ko: '배율 {n}%, 누르면 100%로', en: 'Zoom {n}%, reset to 100%' },
  'stream.attachment.download': { ko: '다운로드', en: 'Download' },
  'stream.attachment.openTab': { ko: '새 탭에서 열기', en: 'Open in new tab' },
  'stream.attachment.docStored': { ko: '이 대화에 첨부된 PDF 문서예요. 보안을 위해 브라우저에서 바로 여는 것은 지원하지 않아요.', en: 'A PDF attached to this conversation. For security, it cannot be opened directly in the browser.' },
  'stream.attachment.lines': { ko: '{n}줄', en: '{n} lines' },

  // 유저 버블
  'stream.userBubble.autoSent': { ko: 'Aether가 자동으로 보냄', en: 'Sent automatically by Aether' },
  'stream.userBubble.autoStop': { ko: '중단', en: 'Stop' },
  'stream.userBubble.copy': { ko: '메시지 복사', en: 'Copy my message' },
  'stream.userBubble.rewind': { ko: '이 메시지부터 되돌리기', en: 'Rewind from here' },
  'stream.userBubble.rewindTitle': { ko: '이 메시지부터 대화를 되돌리고 글을 입력창으로 가져와요', en: 'Rewind from this message and bring its text back to the composer' },

  // 되돌린 구간 표시줄
  'stream.rewound.label': { ko: '메시지 {n}개를 되돌렸어요', en: '{n} messages rewound' },
  'stream.rewound.labelPlain': { ko: '여기서 대화를 되돌렸어요', en: 'Conversation rewound here' },
  'stream.rewound.show': { ko: '보기', en: 'Show' },
  'stream.rewound.hide': { ko: '접기', en: 'Hide' },
  'stream.rewound.heading': { ko: '되돌린 대화', en: 'Rewound conversation' },
  'stream.rewound.loading': { ko: '불러오는 중…', en: 'Loading…' },
  'stream.rewound.failed': { ko: '불러오지 못했어요. 다시 눌러 보세요', en: 'Could not load it. Tap to try again' },
  'stream.rewound.truncated': { ko: '앞부분 {n}건만 보여요', en: 'Showing only the first {n} items' },

  // 대기 큐 버블
  'stream.queued.cancel': { ko: '대기 취소', en: 'Cancel queued message' },
  'stream.queued.images': { ko: '이미지 {count}개', en: 'Images: {count}' },
  'stream.queued.docs': { ko: '문서 {count}개', en: 'Documents: {count}' },
  'stream.queued.texts': { ko: '텍스트 파일 {count}개', en: 'Text files: {count}' },
  'stream.queued.title': { ko: '대기 중: 현재 응답이 끝나면 자동으로 전송돼요', en: 'Queued — will send automatically once the current turn finishes' },
  'stream.queued.held': { ko: '아직 보내지 않았어요. 지금 보내기를 누르거나 다음 응답이 정상으로 끝나면 전송돼요', en: 'Not sent yet. Send it now, or it goes out after the next response finishes normally' },
  'stream.queued.edit': { ko: '대기 메시지 수정', en: 'Edit queued message' },
  'stream.queued.sendNow': { ko: '지금 보내기', en: 'Send queued messages now' },

  // 도구런
  'stream.toolRun.failedCount': { ko: '{count}개 실패', en: '{count} failed' },
  'stream.toolRun.collapse': { ko: '도구 사용 {count}회 접기', en: 'Collapse {count} actions' },
  'stream.toolRun.expandTitle': { ko: '도구 사용 내역 펼치기', en: 'Expand actions' },
  'stream.toolRun.count': { ko: '도구 사용 {count}회', en: '{count} actions' },

  // 팀 작업 카드 (ToolKind task)
  'stream.team.role.explore': { ko: '탐색', en: 'Explore' },
  'stream.team.role.implement': { ko: '구현', en: 'Implement' },
  'stream.team.role.review': { ko: '리뷰', en: 'Review' },
  'stream.team.role.generic': { ko: '작업', en: 'Task' },
  'stream.team.status.running': { ko: '실행 중', en: 'Running' },
  'stream.team.status.waiting': { ko: '답변 대기', en: 'Waiting on you' },
  'stream.team.status.done': { ko: '완료', en: 'Done' },
  'stream.team.status.failed': { ko: '실패', en: 'Failed' },
  'stream.team.files': { ko: '수정한 파일', en: 'Files touched' },
  'stream.team.noSummary': { ko: '요약이 아직 없어요', en: 'No summary yet' },

  // 결과 푸터
  'stream.result.failed': { ko: '실패', en: 'Failed' },
  'stream.result.success': { ko: '완료', en: 'Done' },
  'stream.result.tokens': { ko: '{tok} 토큰', en: '{tok} tokens' },
  'stream.result.overloaded': { ko: '서버 과부하(일시적) · ', en: 'Server overload (temporary) · ' },

  // 인증 만료 배너
  'stream.reasoning.label': { ko: '생각 과정', en: 'Thinking' },
  'stream.plan.label': { ko: '계획', en: 'Plan' },
  'stream.todo.leftover': { ko: '남은 항목 {n}개', en: '{n} unchecked items' },

  // running 오브
  'stream.runningOrb.text': { ko: '생각하는 중…', en: 'Thinking…' },
  'stream.runningOrb.workingText': { ko: '작업 중…', en: 'Working…' },
  'stream.runningOrb.waitingText': { ko: '응답 대기 중…', en: 'Waiting for your response…' },
  'stream.runningOrb.stoppingText': { ko: '응답 중단 중…', en: 'Stopping response…' },
  'stream.runningOrb.goAnswer': { ko: '응답하러 가기', en: 'Answer now' },

  // 스켈레톤 · 이전 대화 로딩
  'stream.skeleton.loading': { ko: '대화 불러오는 중', en: 'Loading conversation' },
  'stream.loadingMask': { ko: '대화를 불러오는 중…', en: 'Loading conversation…' },
  'stream.olderLoading': { ko: '이전 대화 불러오는 중', en: 'Loading older messages…' },
  'stream.olderFailed': { ko: '이전 대화를 불러오지 못했어요.', en: 'Could not load older messages.' },
  'stream.olderRetry': { ko: '다시 시도', en: 'Try again' },

  // 코드블록 복사
  'stream.copyCode': { ko: '코드 복사', en: 'Copy code' },
  // 답변 전체 복사 — 답 아래 아이콘. 마우스를 올리면 copyHint가 검게 뜬다. 길게 누르거나 우클릭하면 보통 글로 옮긴다.
  'stream.copyResponse': { ko: '복사', en: 'Copy' },
  'stream.copyHint': { ko: '복사 · 길게 누르면 서식 없이', en: 'Copy · hold for plain text' },
  'stream.copied': { ko: '복사됨', en: 'Copied' },
  'stream.copiedPlain': { ko: '서식 없이 복사됨', en: 'Copied as plain text' },
  'stream.code.plain': { ko: '코드', en: 'Code' },
  'stream.code.wrap': { ko: '줄바꿈', en: 'Wrap lines' },
  'stream.code.unwrap': { ko: '한 줄로', en: 'Scroll long lines' },
  'stream.code.collapse': { ko: '접기', en: 'Collapse' },
  'stream.code.expand': { ko: '펼치기', en: 'Expand' },
  'stream.code.download': { ko: '파일로 저장', en: 'Download file' },

  // diff 미리보기
  'stream.diff.secretHidden': { ko: '비밀 정보가 있는 경로라 미리보기를 숨겼어요', en: 'Secret path, content preview hidden' },
  'stream.diff.binary': { ko: '바이너리 파일이라 미리보기가 없어요', en: 'Binary file, no preview' },
  'stream.diff.truncated': { ko: '파일이 커서 변경 내용을 생략했어요', en: 'File too large, diff omitted (truncated)' },
  'stream.diff.noPreview': { ko: '변경 미리보기 없음', en: 'No change preview' },
  'stream.diff.replaceAll': { ko: '일치하는 곳을 모두 바꿔요', en: 'Replaces every match' },
  'stream.diff.beforeUnknown': { ko: '수정 전 내용이 기록에 없어 전체 내용을 표시해요', en: 'The content before the edit is not in the record, so the whole content is shown' },
  'stream.diffComment.open': { ko: '{at} 지적하기', en: 'Comment on {at}' },
  'stream.diffComment.edit': { ko: '{at} 지적 수정', en: 'Edit the comment on {at}' },
  'stream.diffComment.line': { ko: '{n}번째 줄', en: 'line {n}' },
  'stream.diffComment.lineDeleted': { ko: '지운 {n}번째 줄', en: 'deleted line {n}' },
  'stream.diffComment.thisLine': { ko: '이 줄', en: 'this line' },
  'stream.diffComment.deletedLine': { ko: '지운 줄', en: 'deleted line' },
  'stream.diffComment.hint': { ko: '줄을 누르면 지적을 남길 수 있어요', en: 'Select a line to leave a comment' },
  'stream.diffComment.placeholder': { ko: '무엇을 바꿔야 하나요?', en: 'What should change?' },
  'stream.diffComment.save': { ko: '저장', en: 'Save' },
  'stream.diffComment.cancel': { ko: '취소', en: 'Cancel' },
  'stream.diffComment.remove': { ko: '삭제', en: 'Delete' },
  'stream.diffComment.moved': { ko: '지금 내용에 없는 줄의 지적이에요', en: 'This comment is on a line that is no longer shown' },
  'stream.diffComment.fillOne': { ko: '지적 1건 입력창에 채우기', en: 'Put 1 comment in the message box' },
  'stream.diffComment.fill': { ko: '지적 {n}건 입력창에 채우기', en: 'Put {n} comments in the message box' },
  'stream.diffComment.clear': { ko: '모두 지우기', en: 'Clear all' },
  'stream.diffComment.clearConfirm': { ko: '한 번 더 누르면 지워요', en: 'Press again to clear' },
  'stream.diffComment.filled': { ko: '지적을 입력창에 넣었어요', en: 'Comments added to the message box' },
  'stream.diffComment.promptHead': { ko: '아래 지적을 반영해 주세요.', en: 'Please address these comments.' },
  'stream.diffComment.promptLabel': { ko: '지적', en: 'Comment' },

  // 턴 영수증 — 턴이 끝난 자리에서 실제로 바뀐 파일, 실패한 명령, 남은 할 일을 보여 준다
  'stream.receipt.title': { ko: '이번 턴 결과', en: 'This turn' },
  'stream.receipt.summary': { ko: '변경 {files} · 실패 {failed} · 남은 할 일 {todos}', en: '{files} changed · {failed} failed · {todos} to-dos left' },
  'stream.receipt.files': { ko: '바뀐 파일', en: 'Changed files' },
  'stream.receipt.viaCommand': { ko: '명령으로 변경', en: 'Changed by a command' },
  'stream.receipt.secret': { ko: '비밀 파일', en: 'Secret file' },
  'stream.receipt.noSnapshot': { ko: '이 턴은 폴더 상태를 저장해 두지 않아서, 명령으로 바뀐 파일은 빠졌을 수 있어요', en: 'Folder state was not recorded for this turn, so files changed by commands may be missing from this list' },
  'stream.receipt.shared': { ko: '같은 폴더에서 다른 세션도 함께 일해서, 명령으로 바뀐 파일은 넣지 않았어요', en: 'Another session worked in the same folder, so files changed by commands are left out' },
  'stream.receipt.partial': { ko: '바뀐 파일이 많아 일부만 보여요', en: 'Too many changed files, showing part of them' },
  'stream.receipt.fromGit': { ko: '이 턴의 기록이 없어 지금 커밋 안 된 변경을 보여 줘요. 다른 턴의 변경이 섞여 있을 수 있어요', en: 'No record for this turn, so this shows the current uncommitted changes. Changes from other turns may be mixed in' },
  'stream.receipt.failed': { ko: '실패한 명령', en: 'Failed commands' },
  'stream.receipt.otherFailed': { ko: '실패한 뒤 다른 명령으로 넘어감', en: 'Failed, then moved on' },
  'stream.receipt.failedNote': { ko: '내가 거절한 명령도 실패로 세요. 누르면 그 자리로 이동해요', en: 'Commands you denied also count as failed. Select one to go to it' },
  'stream.receipt.todos': { ko: '남은 할 일', en: 'To-dos left' },
  'stream.receipt.leftovers': { ko: '지운 이름이 남은 곳 찾기', en: 'Find leftover names' },
  'stream.receipt.leftoversHint': { ko: '지운 파일이나 함수의 이름이 코드에 아직 있는지 찾아요. 이름만 같은 다른 것일 수도 있어요', en: 'Looks for names of deleted files or functions still in the code. Some may just share the name' },
  'stream.receipt.leftoversNone': { ko: '남은 곳이 없어요', en: 'Nothing left' },
  'stream.receipt.leftoversPartial': { ko: '시간이 오래 걸려 일부만 찾았어요', en: 'Took too long, so only part was searched' },
  'stream.receipt.loadFailed': { ko: '이 턴의 결과를 불러오지 못했어요', en: "Couldn't load this turn's result" },
  'stream.receipt.retry': { ko: '다시 시도', en: 'Try again' },
  'stream.diff.inexact': { ko: '미리보기가 실제 결과와 다를 수 있어요', en: 'Preview may differ from the actual result (inexact)' },
}
