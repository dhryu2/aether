// 알림(OS) 문자열 — 판정부(notify/). 제목은 대개 `{name} · <라벨>` 꼴.
import type { Dict } from "./types";

export const notify: Dict = {
  // 보안 사건 알림(새 기기 로그인·비밀번호 변경 등). 제목은 공통, 본문은 사건별.
  "notify.security.title": { ko: "Aether · 보안 알림", en: "Aether · Security alert" },
  "notify.security.login": { ko: "새 기기에서 로그인했어요 ({device})", en: "New sign-in from {device}" },
  "notify.security.passwordChanged": { ko: "비밀번호가 바뀌었어요. 모든 기기에서 다시 로그인해야 하고, 등록된 패스키도 모두 삭제됐어요", en: "Your password was changed. All devices must sign in again, and all registered passkeys were deleted" },
  "notify.security.deviceSignedOut": { ko: "로그인한 기기 하나를 원격으로 로그아웃했어요", en: "A signed-in device was signed out remotely" },
  "notify.security.othersSignedOut": { ko: "다른 모든 기기를 로그아웃했고, 등록된 패스키도 모두 삭제됐어요", en: "All other devices were signed out, and all registered passkeys were deleted" },
  "notify.security.tokenReuse": { ko: "탈취가 의심되는 로그인 토큰 재사용이 감지되어 그 기기의 연결을 끊었어요", en: "Reuse of a sign-in token was detected, so that device was disconnected" },
  "notify.security.remoteAccessOn": { ko: "원격 접속을 켰어요", en: "Remote access was turned on" },
  "notify.security.remoteAccessOff": { ko: "원격 접속을 껐어요", en: "Remote access was turned off" },
  "notify.security.restoreScheduled": { ko: "DB 백업 복원을 예약했어요. 다음 재시작 때 적용돼요", en: "A database restore was scheduled for the next restart" },
  "notify.security.updateInstall": { ko: "업데이트 설치를 시작했어요", en: "An update install was started" },
  "notify.security.apiKeySaved": { ko: "AI 서비스 API 키를 저장했어요", en: "An AI service API key was saved" },
  "notify.security.apiKeyRemoved": { ko: "AI 서비스 API 키를 지웠어요", en: "An AI service API key was removed" },
  "notify.security.passkeyLogin": { ko: "패스키로 새 기기에서 로그인했어요 ({device})", en: "New passkey sign-in from {device}" },
  "notify.security.passkeyAdded": { ko: "새 패스키가 등록되었어요", en: "A new passkey was registered" },
  "notify.security.passkeyRemoved": { ko: "패스키 하나가 삭제되었어요", en: "A passkey was removed" },
  "notify.security.unknownDevice": { ko: "알 수 없는 기기", en: "an unknown device" },

  // 잠금화면 미리보기 숨기기 — 본문 대신 보내는 상태 요약
  "notify.hidden.title": { ko: "Aether", en: "Aether" },
  "notify.hidden.permission": { ko: "승인 요청이 기다리고 있어요", en: "An approval request is waiting" },
  "notify.hidden.question": { ko: "답을 기다리는 질문이 있어요", en: "A question is waiting for your answer" },
  "notify.hidden.done": { ko: "작업이 끝났어요", en: "A task finished" },
  "notify.hidden.attention": { ko: "확인이 필요해요", en: "Something needs your attention" },

  // 권한 요청
  "notify.permission.title": { ko: "{name} · 권한 요청", en: "{name} · Permission request" },
  "notify.permission.waiting": { ko: "{tool} 승인 대기", en: "{tool} awaiting approval" },

  // 질문
  "notify.question.title": { ko: "{name} · 질문", en: "{name} · Question" },
  "notify.question.waiting": { ko: "선택을 기다려요", en: "Waiting for your choice" },
  "notify.question.more": { ko: " (외 {n}개)", en: " (+{n} more)" },

  // 계획 검토 대기
  "notify.plan.title": { ko: "{name} · 계획 검토", en: "{name} · Plan review" },
  "notify.plan.waiting": { ko: "계획 승인을 기다려요", en: "Waiting for plan approval" },

  // 턴 완료
  "notify.done.title": { ko: "{name} · 완료", en: "{name} · Done" },
  "notify.done.generic": { ko: "응답이 끝났어요", en: "The response has finished" },

  // 턴 실패
  "notify.failed.title": { ko: "{name} · 실패", en: "{name} · Failed" },
  "notify.failed.overload": { ko: "서버 과부하(일시적) — 잠시 후 다시 시도하세요", en: "Server overloaded (temporary) — retry shortly" },
  "notify.failed.generic": { ko: "응답에 실패했어요", en: "The turn failed" },

  // 레이트리밋
  "notify.ratelimit.title": { ko: "{name} · 사용 한도 도달", en: "{name} · Rate limit reached" },
  "notify.ratelimit.body": {
    ko: "{type}에 도달했어요. 잠시 후 다시 시도하거나 더 가벼운 모델로 바꾸세요",
    en: "{type} limit — retry shortly or switch to a lighter model",
  },
  "notify.ratelimit.fallbackType": { ko: "사용 한도", en: "Usage" },

  // 자동 재개가 멈춤
  "notify.autoResume.gaveUp.title": { ko: "{name} · 자동 재개 멈춤", en: "{name} · Auto-resume stopped" },
  "notify.autoResume.gaveUp.body": { ko: "자동 재개를 3번 보냈지만 계속 막혔어요. 확인이 필요해요", en: "Auto-resume was sent 3 times but kept getting blocked. Please check" },
  "notify.autoResume.sendFailed.title": { ko: "{name} · 자동 재개 실패", en: "{name} · Auto-resume failed" },
  "notify.autoResume.sendFailed.body": { ko: "자동 재개를 보내지 못했어요. {detail}", en: "Could not send the auto-resume message. {detail}" },
  "autoResume.defaultText": { ko: "한도로 멈춘 곳부터 이어서 진행해", en: "Continue from where the limit stopped you" },
  "autoResume.restartText": { ko: "서버 재시작으로 끊긴 곳부터 이어서 진행해", en: "Continue from where the server restart cut you off" },
  "autoResume.restartCut": { ko: "서버 재시작으로 작업이 끊겼어요", en: "Cut off by a server restart" },

  // 비정상 종료
  "notify.crashed.title": { ko: "{name} · 비정상 종료", en: "{name} · Crashed" },
  "notify.crashed.generic": { ko: "세션이 비정상 종료됐어요", en: "The session crashed" },

  // 인증 만료
  "notify.auth.title": { ko: "{name} · {provider} 로그인 만료", en: "{name} · {provider} auth expired" },
  "notify.auth.body": {
    ko: "터미널에서 {provider} 프로그램을 실행해 다시 로그인하세요",
    en: "Run the {provider} program in a terminal and log in again.",
  },

  // 컨텍스트 한계 임박
  "notify.ctx.title": { ko: "컨텍스트 한계 임박", en: "Context limit approaching" },
  "notify.ctx.body": {
    ko: "{name} 컨텍스트 {pct}% 사용 — /compact 또는 정리를 권해요",
    en: "{name} context {pct}% used — consider /compact or cleanup",
  },
  "notify.ctx.fallbackName": { ko: "세션", en: "Session" },
};
