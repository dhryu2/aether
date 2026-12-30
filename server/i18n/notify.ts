// 알림(OS) 문자열 — 판정부(notify/). 제목은 대개 `{name} · <라벨>` 꼴.
import type { Dict } from "./types";

export const notify: Dict = {
  // 보안 사건 알림(새 기기 로그인·비밀번호 변경 등). 제목은 공통, 본문은 사건별.
  "notify.security.title": { ko: "Aether · 보안 알림", en: "Aether · Security alert" },
  "notify.security.login": { ko: "새 기기에서 로그인했어요 ({device})", en: "New sign-in from {device}" },
  "notify.security.passwordChanged": { ko: "비밀번호가 바뀌었어요. 모든 기기에서 다시 로그인해야 하고, 등록된 패스키도 모두 삭제됐어요", en: "Your password was changed. All devices must sign in again, and all registered passkeys were deleted" },
  "notify.security.deviceSignedOut": { ko: "로그인한 기기 하나를 원격으로 로그아웃했어요", en: "A signed-in device was signed out remotely" },
  "notify.security.othersSignedOut": { ko: "다른 모든 기기를 로그아웃했고, 등록된 패스키도 모두 삭제됐어요", en: "All other devices were signed out, and all registered passkeys were deleted" },
  "notify.security.tokenReuse": { ko: "탈취가 의심되는 로그인 토큰 재사용이 감지되어 그 기기의 연결을 끊었어요", en: "Suspicious reuse of a sign-in token was detected, so that device was disconnected" },
  "notify.security.remoteAccessOn": { ko: "원격 접속을 켰어요", en: "Remote access was turned on" },
  "notify.security.remoteAccessOff": { ko: "원격 접속을 껐어요", en: "Remote access was turned off" },
  "notify.security.restoreScheduled": { ko: "DB 백업 복원을 예약했어요. 다음 재시작 때 적용돼요", en: "A database restore was scheduled for the next restart" },
  "notify.security.updateInstall": { ko: "업데이트 설치를 시작했어요", en: "Update installation started" },
  "notify.security.apiKeySaved": { ko: "AI 서비스 API 키를 저장했어요", en: "An AI service API key was saved" },
  "notify.security.apiKeyRemoved": { ko: "AI 서비스 API 키를 지웠어요", en: "An AI service API key was removed" },
  "notify.security.passkeyLogin": { ko: "패스키로 새 기기에서 로그인했어요 ({device})", en: "New passkey sign-in from {device}" },
  "notify.security.passkeyAdded": { ko: "새 패스키가 등록되었어요", en: "A new passkey was registered" },
  "notify.security.passkeyRemoved": { ko: "패스키 하나가 삭제되었어요", en: "A passkey was removed" },
  "notify.security.unknownDevice": { ko: "알 수 없는 기기", en: "an unknown device" },

  // 잠금화면 미리보기 숨기기 — 본문 대신 보내는 상태 요약
  "notify.security.acpAdded": { ko: "외부 ACP 에이전트 {name}이(가) 등록됐어요", en: "External ACP agent {name} was added" },
  "notify.security.channelsChanged": { ko: "외부 알림(웹훅·ntfy) 설정이 바뀌었어요", en: "External notification (webhook or ntfy) settings were changed" },

  // 외부 알림 출구(웹훅·ntfy)
  "notify.channel.kind.permission": { ko: "권한 요청", en: "Permission request" },
  "notify.channel.kind.question": { ko: "질문", en: "Question" },
  "notify.channel.kind.plan": { ko: "계획 검토", en: "Plan review" },
  "notify.channel.kind.done": { ko: "완료", en: "Done" },
  "notify.channel.kind.failed": { ko: "실패", en: "Failed" },
  "notify.channel.kind.rate_limit": { ko: "사용 한도", en: "Rate limit" },
  "notify.channel.kind.crashed": { ko: "비정상 종료", en: "Crashed" },
  "notify.channel.kind.auth": { ko: "로그인 만료", en: "Sign-in expired" },
  "notify.channel.kind.interrupted_request": { ko: "끊긴 요청", en: "Interrupted request" },
  "notify.channel.kind.context": { ko: "컨텍스트 한계 임박", en: "Context limit approaching" },
  "notify.channel.kind.test": { ko: "시험 알림", en: "Test notification" },
  "notify.channel.error.invalid": { ko: "입력값의 형식이 맞지 않아요", en: "The input is not valid" },
  "notify.channel.error.url": { ko: "http:// 또는 https://로 시작하는 주소를 넣으세요. 주소에 아이디와 비밀번호는 넣을 수 없어요", en: "Enter an address that starts with http:// or https://, without a username or password" },
  "notify.channel.error.blocked": { ko: "이 주소로는 보낼 수 없어요(클라우드 메타데이터·링크 로컬 주소)", en: "This address is not allowed (cloud metadata or link-local)" },
  "notify.channel.error.topic": { ko: "토픽은 영문, 숫자, _, -만 64자까지 쓸 수 있어요", en: "A topic may use up to 64 ASCII letters, digits, _ and -" },
  "notify.channel.error.header": { ko: "헤더 이름과 값을 함께 넣으세요. Host, Content-Type 같은 기본 헤더 이름은 쓸 수 없어요", en: "Enter both a header name and value. Standard headers such as Host or Content-Type can't be used" },
  "notify.channel.error.secret": { ko: "비밀값에는 줄바꿈, 제어 문자, 한글을 넣을 수 없어요", en: "The secret can't contain line breaks, control characters, or non-Latin text" },
  "notify.channel.error.required": { ko: "켜려면 보낼 곳(주소 또는 토픽)을 넣으세요", en: "Enter a destination (address or topic) before turning this on" },
  "notify.channel.error.originChanged": { ko: "보낼 서버가 바뀌었어요. 저장된 비밀값을 다시 넣거나 지우세요", en: "The destination server changed. Enter the saved secret again or remove it" },
  "notify.channel.fail.not_configured": { ko: "보낼 곳이 저장돼 있지 않아요", en: "No destination is saved" },
  "notify.channel.fail.blocked": { ko: "허용되지 않는 주소예요", en: "The address is not allowed" },
  "notify.channel.fail.dns": { ko: "서버 이름을 찾지 못했어요. 주소를 확인하세요", en: "The server name could not be resolved. Check the address" },
  "notify.channel.fail.timeout": { ko: "5초 안에 응답이 없었어요", en: "No response within 5 seconds" },
  "notify.channel.fail.redirect": { ko: "다른 주소로 넘기는 응답이라 보내지 않았어요. 최종 주소를 넣으세요", en: "The server returned a redirect, so the notification was not sent. Enter the final address" },
  "notify.channel.fail.network": { ko: "연결하지 못했어요. 주소와 서버 상태를 확인하세요", en: "Could not connect. Check the address and the server" },
  "notify.channel.fail.http": { ko: "서버가 {status}로 거절했어요. 주소와 비밀값을 확인하세요", en: "The server rejected the request ({status}). Check the address and secret" },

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
  "notify.failed.generic": { ko: "응답에 실패했어요", en: "The response failed" },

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
