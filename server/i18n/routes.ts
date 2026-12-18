// API 에러/응답 문자열 — routes/*.ts에서 res.json({ error })로 프론트에 전달되는 사용자대상 메시지.
import type { Dict } from "./types";

export const routes: Dict = {
  // 공통(여러 라우트에서 재사용)
  "routes.common.sessionNotFound": { ko: "세션을 찾을 수 없어요", en: "Session not found" },
  "routes.common.nameRequired": { ko: "name(문자열) 필요", en: "name (string) required" },
  "routes.common.authRequired": { ko: "로그인이 필요해요", en: "Authentication required" },
  "routes.common.internalError": { ko: "서버 오류가 발생했어요", en: "Internal error" },
  "routes.common.apiNotFound": { ko: "API 경로 없음", en: "API route not found" },

  // 인증(비밀번호 모드)
  "routes.auth.reauthRequired": { ko: "안전을 위해 이 작업 전에 비밀번호를 한 번 더 입력해 주세요", en: "For your security, enter your password again before doing this" },
  "routes.common.remoteDisabled": { ko: "이 기능은 이 맥에서만 쓸 수 있도록 꺼져 있어요", en: "This feature is turned off for remote access" },
  "routes.auth.failed": { ko: "로그인하지 못했어요. 비밀번호를 확인한 뒤 다시 시도해 주세요", en: "Could not sign in. Check your password and try again" },
  "routes.auth.deviceCurrent": { ko: "지금 쓰고 있는 기기는 여기서 로그아웃할 수 없어요. 다른 기기에서 정리해 주세요", en: "You cannot sign out the device you are using from here. Sign it out from another device" },
  "routes.auth.deviceNotFound": { ko: "이 기기를 찾을 수 없어요. 이미 로그아웃했을 수 있으니 목록을 새로 고쳐 주세요", en: "This device was not found. It may already be signed out, so refresh the list" },
  "routes.auth.passwordInvalid": { ko: "새 비밀번호는 8자 이상으로 정해 주세요. 너무 길면(72바이트 초과) 저장할 수 없어요", en: "Choose a new password with at least 8 characters. It cannot be longer than 72 bytes" },
  "routes.auth.currentWrong": { ko: "현재 비밀번호가 맞지 않아요. 다시 확인해 주세요", en: "Your current password is not right. Please check it and try again" },
  "routes.auth.saveFailed": { ko: "비밀번호를 저장하지 못했어요. 잠시 후 다시 시도해 주세요", en: "Could not save the password. Please try again in a moment" },
  "routes.auth.tooMany": { ko: "로그인 시도가 많아 잠시 막아 두었어요. 잠시 후 다시 시도해 주세요", en: "Sign-in is paused after too many tries. Please try again a little later" },
  "routes.auth.passkeyUnsupportedOrigin": { ko: "이 주소에서는 패스키를 쓸 수 없어요. 도메인 주소로 접속한 뒤 다시 시도해 주세요", en: "Passkeys do not work on this address. Open Aether through its domain name and try again" },
  "routes.auth.passkeyFailed": { ko: "패스키를 확인하지 못했어요. 다시 시도하거나 비밀번호로 로그인해 주세요", en: "Could not verify the passkey. Try again or sign in with your password" },
  "routes.auth.passkeyStoreFailed": { ko: "패스키 파일을 읽지 못해서 아무것도 바꾸지 않았어요. 파일 상태를 확인해 주세요", en: "The passkey file could not be read, so nothing was changed. Please check the file" },
  "routes.auth.passkeyLimit": { ko: "패스키는 20개까지 등록할 수 있어요. 쓰지 않는 패스키를 지운 뒤 다시 등록해 주세요", en: "You can register up to 20 passkeys. Remove one you no longer use and try again" },
  "routes.auth.passkeyNotFound": { ko: "이 패스키를 찾을 수 없어요. 이미 지워졌을 수 있으니 목록을 새로 고쳐 주세요", en: "This passkey was not found. It may already be removed, so refresh the list" },

  // 시스템
  "routes.system.backupBusy": { ko: "백업이 이미 진행 중이에요", en: "A backup is already running" },
  "routes.system.backupFailed": { ko: "백업하지 못했어요", en: "Could not create the backup" },
  "routes.system.backupIdInvalid": { ko: "백업 id가 올바르지 않습니다", en: "Invalid backup id" },
  "routes.system.backupNotFound": { ko: "그 백업을 찾을 수 없어요", en: "Backup not found" },
  "routes.system.updateVersionChanged": { ko: "그 사이 새 버전이 나왔어요. 버전을 확인한 뒤 다시 업데이트해 주세요.", en: "A newer version came out in the meantime. Check the version and update again." },
  "routes.system.logQueryInvalid": { ko: "lines는 정수, level은 log·warn·error 중 하나여야 합니다", en: "lines must be an integer and level one of log, warn, error" },

  // 세션
  "routes.sessions.noProviderAvailable": { ko: "쓸 수 있는 AI 서비스가 없어요. AI 프로그램을 설치하고 터미널에서 로그인하세요", en: "No service is available. Install an AI program and sign in from your terminal" },
  "routes.sessions.providerRequired": { ko: "쓸 수 있는 서비스가 둘 이상입니다. provider를 지정하세요: {providers}", en: "More than one service is available. Specify a provider: {providers}" },
  "routes.sessions.createFailed": { ko: "세션을 생성할 수 없어요", en: "Could not create session" },
  "routes.sessions.providerUnavailable.not_installed": { ko: "{provider} 프로그램이 이 컴퓨터에 없어 세션을 만들 수 없어요", en: "{provider} is not installed on this computer, so a session cannot be created" },
  "routes.sessions.providerUnavailable.requires": { ko: "{provider}를 쓰려면 {requires} 프로그램이 필요해요. {requires}를 설치한 뒤 다시 시도하세요", en: "{provider} needs the {requires} program. Install {requires} and try again" },
  "routes.sessions.providerUnavailable.logged_out": { ko: "{provider}에 로그인돼 있지 않아 세션을 만들 수 없어요. 터미널에서 {provider} 프로그램을 실행해 로그인하세요", en: "{provider} is not logged in, so a session cannot be created. Run the {provider} program in a terminal and log in" },
  "routes.sessions.providerUnavailable.unreachable": { ko: "{provider} 서버가 응답하지 않아 세션을 만들 수 없어요", en: "The {provider} server is not responding, so a session cannot be created" },
  "routes.sessions.providerUnavailable.no_models": { ko: "{provider}에 설치된 모델이 없어 세션을 만들 수 없어요", en: "{provider} has no downloaded models, so a session cannot be created" },
  "routes.sessions.providerUnavailable.check_failed": { ko: "{provider}를 쓸 수 있는지 확인하지 못해 세션을 만들 수 없어요", en: "Could not check whether {provider} is usable, so a session cannot be created" },
  "routes.sessions.providerUnavailable.sdk_unavailable": { ko: "{provider}에 필요한 구성 요소를 불러오지 못해 세션을 만들 수 없어요", en: "Could not load the components {provider} needs, so a session cannot be created" },
  "routes.sessions.beforeRequired": { ko: "before가 필요합니다", en: "before is required" },
  "routes.sessions.eventsReadFailed": { ko: "이벤트를 읽을 수 없어요", en: "Could not read events" },
  "routes.sessions.rewindBadSeq": { ko: "되돌릴 메시지의 번호가 올바르지 않아요", en: "That message number cannot be rewound" },
  "routes.sessions.hiddenRangeBad": { ko: "숨긴 대화 구간이 아니에요", en: "That is not a rewound part of the conversation" },
  "routes.sessions.rewind.busy": { ko: "작업 중에는 되돌릴 수 없어요", en: "Wait until the current turn finishes before rewinding" },
  "routes.sessions.rewind.missing": { ko: "세션을 찾을 수 없어요", en: "Session not found" },
  "routes.sessions.rewind.notfound": { ko: "되돌릴 메시지를 찾지 못했어요", en: "Could not find that message to rewind" },
  "routes.sessions.diaryBusy": {
    ko: "대화 저장 방식을 전환하는 중이라 지금은 메시지를 받지 않아요",
    en: "Session history is switching stores, so new input is paused",
  },
  "routes.sessions.questionnaire.shape": {
    ko: "질문지 답은 id와 answers가 있어야 합니다",
    en: "A questionnaire answer needs an id and answers",
  },
  "routes.sessions.questionnaire.answersInvalid": {
    ko: "질문지 답 모양이 맞지 않습니다",
    en: "The questionnaire answers are malformed",
  },
  "routes.sessions.questionnaire.withBrief": {
    ko: "질문지 답은 브리프와 함께 보낼 수 없습니다",
    en: "A questionnaire answer cannot be sent together with a brief",
  },
  "routes.sessions.questionnaire.withAttachments": {
    ko: "질문지 답에는 이미지나 문서를 함께 보낼 수 없습니다",
    en: "A questionnaire answer cannot include images or documents",
  },
  "routes.sessions.questionnaire.idRequired": {
    ko: "질문지 답에는 clientMessageId가 필요합니다",
    en: "A questionnaire answer needs a clientMessageId",
  },
  "routes.sessions.questionnaire.retryDiffers": {
    ko: "같은 전송 식별자로 이미 다른 답이 기록돼 있습니다",
    en: "A different answer was already recorded under this message id",
  },
  "routes.sessions.questionnaire.notOpen": {
    ko: "열려 있는 질문지가 아니에요",
    en: "That questionnaire is not open",
  },
  "routes.sessions.diaryUnavailable": {
    ko: "대화 저장 데이터베이스를 읽지 못했어요",
    en: "Could not read the session history database",
  },
  "routes.sessions.imagesMustBeArray": { ko: "images는 배열이어야 합니다", en: "images must be an array" },
  "routes.sessions.maxImages": { ko: "이미지는 최대 {max}개까지", en: "Up to {max} images allowed" },
  "routes.sessions.unsupportedImageFormat": {
    ko: "지원하지 않는 이미지 형식(png·jpeg·gif·webp만)",
    en: "Unsupported image format (png, jpeg, gif, webp only)",
  },
  "routes.sessions.imageDataEmpty": { ko: "이미지 데이터가 비어 있습니다", en: "Image data is empty" },
  "routes.sessions.imageTooLarge": { ko: "이미지가 너무 커요(개당 ~6MB 이하)", en: "Image is too large (max ~6MB each)" },
  "routes.sessions.documentsMustBeArray": { ko: "documents는 배열이어야 합니다", en: "documents must be an array" },
  "routes.sessions.maxDocuments": { ko: "문서는 최대 {max}개까지", en: "Up to {max} documents allowed" },
  "routes.sessions.unsupportedDocFormat": { ko: "지원하지 않는 문서 형식(PDF만)", en: "Unsupported document format (PDF only)" },
  "routes.sessions.docDataEmpty": { ko: "문서 데이터가 비어 있습니다", en: "Document data is empty" },
  "routes.sessions.attachmentMissing": { ko: "첨부 파일을 찾을 수 없습니다. 다시 첨부해 주세요", en: "Attachment not found. Please attach it again" },
  "routes.sessions.pdfTooLarge": { ko: "PDF가 너무 커요(개당 ~10MB 이하)", en: "PDF is too large (max ~10MB each)" },
  "routes.sessions.textsMustBeArray": { ko: "texts는 배열이어야 합니다", en: "texts must be an array" },
  "routes.sessions.maxTexts": { ko: "글자 파일은 최대 {max}개까지", en: "Up to {max} text files allowed" },
  "routes.sessions.textDataEmpty": { ko: "글자 파일 내용이 비어 있습니다", en: "Text file content is empty" },
  "routes.sessions.textTooLarge": { ko: "글자 파일이 너무 커요(개당 256KB 이하)", en: "Text file is too large (max 256KB each)" },
  "routes.sessions.textAttachmentHeader": { ko: "첨부: {name}", en: "Attachment: {name}" },
  "routes.sessions.textOrAttachmentRequired": {
    ko: "text 또는 첨부(images·documents·texts) 필요",
    en: "text or an attachment (images/documents/texts) is required",
  },
  "routes.sessions.cannotOpen": { ko: "세션을 열 수 없어요", en: "Could not open session" },
  "routes.sessions.archiveBodyInvalid": { ko: "archived(true/false) 필요", en: "archived (true/false) is required" },
  "routes.sessions.deletePurgeInvalid": { ko: "purge는 0 또는 1이어야 해요", en: "purge must be 0 or 1" },
  "routes.sessions.purgeFailed": {
    ko: "완전 삭제를 끝내지 못했어요. 다시 시도해 주세요.",
    en: "Could not finish deleting everything. Please try again.",
  },
  "routes.sessions.archiveBusy": {
    ko: "작업이 진행 중이거나 답을 기다리고 있어 보관할 수 없어요. 끝난 뒤에 보관하세요.",
    en: "This session is working or waiting for you, so it cannot be archived yet. Archive it after it settles.",
  },
  "routes.sessions.archivedReadOnly": {
    ko: "보관된 세션이에요. 보관을 해제한 뒤 이어서 대화하세요.",
    en: "This session is archived. Unarchive it to continue the conversation.",
  },
  "routes.sessions.notFoundAlt": { ko: "세션을 찾을 수 없어요", en: "Session not found" },
  "routes.sessions.modelRequired": { ko: "model(문자열) 필요", en: "model (string) required" },
  "routes.sessions.commandInvalid": {
    ko: "명령 이름의 형식이 올바르지 않습니다(1~64자, 제어 문자·앞의 '-' 불가)",
    en: "Malformed command name (1-64 characters, no control characters, cannot start with '-')",
  },
  "routes.sessions.commandArgumentsInvalid": {
    ko: "명령 인자는 문자열이어야 하며 {max}자를 넘을 수 없습니다.",
    en: "Command arguments must be a string no longer than {max} characters.",
  },
  // 어떤 값이 되는지는 모델마다 다르고 provider만 안다 → 목록을 문구에 박지 않는다.
  //   박아두면 Codex 세션이 자기 어휘로 보낸 값을 거부당하면서 Claude 목록을 안내받는다.
  "routes.sessions.effortInvalid": {
    ko: "effort 값의 형식이 올바르지 않습니다(1~64자, 제어 문자·앞의 '-' 불가)",
    en: "Malformed effort value (1-64 characters, no control characters, cannot start with '-')",
  },
  "routes.sessions.isolatedInvalid": {
    ko: "isolated는 true 또는 false여야 합니다",
    en: "isolated must be true or false",
  },
  "routes.sessions.mcpServersNeedIsolated": {
    ko: "mcpServers는 isolated가 true일 때만 쓸 수 있습니다",
    en: "mcpServers is only allowed when isolated is true",
  },
  "routes.sessions.mcpServersInvalid": {
    ko: "mcpServers는 이름(소문자로 시작, 영숫자·_·-, 32자 이내) → http://127.0.0.1 또는 http://localhost 주소의 객체여야 하며 8개까지입니다",
    en: "mcpServers must map names (lowercase start, alphanumerics/_/-, up to 32 chars) to http://127.0.0.1 or http://localhost URLs, at most 8",
  },
  "routes.sessions.isolatedUnsupported": {
    ko: "이 AI 제공자는 격리 세션을 지원하지 않습니다",
    en: "This AI provider does not support isolated sessions",
  },
  "routes.sessions.permissionModeInvalid": {
    ko: "permissionMode는 manual, edits, auto, full 중 하나여야 합니다",
    en: "permissionMode must be one of manual, edits, auto, full",
  },
  "routes.sessions.sessionGone": {
    ko: "세션이 방금 잠들어서 적용하지 않았어요. 다시 시도해 주세요",
    en: "The session just went to sleep, so this change was not applied. Please try again",
  },
  "routes.sessions.permissionModeConflict": {
    ko: "그 사이 권한 모드가 바뀌어서 적용하지 않았어요. 다시 골라 주세요",
    en: "The permission mode changed in the meantime, so this change was not applied. Please pick again",
  },
  "routes.sessions.permissionModeUnavailable": {
    ko: "이 세션에서는 쓸 수 없는 권한 모드입니다",
    en: "That permission mode is not available for this session",
  },
  // 모델 이름도 형식만 본다 — 실제로 있는 이름인지는 provider가 판정한다.
  "routes.sessions.modelMalformed": {
    ko: "모델 이름의 형식이 올바르지 않습니다(1~64자, 제어 문자·앞의 '-' 불가)",
    en: "Malformed model name (1-64 characters, no control characters, cannot start with '-')",
  },
  // 세션이 정해진 시간 안에 준비되지 않았다 — 사용자가 고칠 값이 없는 실패라 모델 오류와 분리한다.
  "routes.sessions.readyTimeout": {
    ko: "세션이 제때 준비되지 않았어요. 잠시 뒤 다시 시도해 주세요.",
    en: "The session did not become ready in time. Please try again in a moment.",
  },
  "routes.sessions.liveOnlyModels": {
    ko: "실행 중인 세션에서만 쓸 수 있어요",
    en: "Only live sessions are supported (disk sessions cannot query models)",
  },
  "routes.sessions.liveOnly": { ko: "실행 중인 세션에서만 쓸 수 있어요", en: "Only live sessions are supported" },
  "routes.sessions.notSupportedByProvider": {
    ko: "이 AI 서비스에서는 지원하지 않는 기능이에요",
    en: "This provider does not support that query",
  },
  "routes.sessions.backgroundTaskIdInvalid": { ko: "작업 id 형식이 맞지 않음", en: "Invalid background task id" },
  "routes.sessions.backgroundTaskNotFound": { ko: "그 백그라운드 작업이 없어요(이미 끝났을 수 있어요)", en: "No such background task (it may have already finished)" },
  "routes.sessions.decisionInvalid": { ko: "decision은 'allow' 또는 'deny'", en: "decision must be 'allow' or 'deny'" },
  "routes.sessions.permissionNotFound": {
    ko: "이미 처리됐거나 만료된 요청이에요",
    en: "Permission request not found (already handled or expired)",
  },
  "routes.sessions.questionParamsRequired": {
    ko: "questionId(문자열)·answers(배열) 필요",
    en: "questionId (string) and answers (array) required",
  },
  "routes.sessions.questionNotFound": {
    ko: "이미 처리됐거나 만료된 요청이에요",
    en: "Question not found (already answered or expired)",
  },
  "routes.sessions.planParamsRequired": {
    ko: "planId(문자열)·decision(approve|revise|cancel) 필요",
    en: "planId (string) and decision (approve|revise|cancel) required",
  },
  "routes.sessions.planReviseRequired": {
    ko: "수정 요청에는 메시지(message)가 필요합니다",
    en: "A revision request needs a message",
  },
  "routes.sessions.planNotFound": {
    ko: "이미 처리됐거나 만료된 요청이에요",
    en: "Plan review not found (already handled or expired)",
  },
  "routes.sessions.extraCapabilityMissing": {
    ko: "이 세션은 이 부가 기능이 없어요",
    en: "This session does not have that extra capability",
  },
  // 답변 형태 강제(8d-3 ⑥ⓒ) — 자유 입력은 custom으로만 받고, answers는 제시된 선택지여야 한다.
  "routes.sessions.answerCountMismatch": {
    ko: "답변 개수가 질문 개수({n})와 다릅니다",
    en: "Answer count does not match the number of questions ({n})",
  },
  "routes.sessions.customCountMismatch": {
    ko: "직접 입력 개수가 질문 개수({n})와 다릅니다",
    en: "Custom-answer count does not match the number of questions ({n})",
  },
  "routes.sessions.answerNotAString": { ko: "답변은 문자열이어야 합니다", en: "Answers must be strings" },
  "routes.sessions.answerNotAnOption": {
    ko: "제시되지 않은 선택지입니다: {value} (직접 입력은 custom으로 보내세요)",
    en: "Not one of the presented options: {value} (send free text as custom)",
  },
  "routes.sessions.answerDuplicate": { ko: "같은 선택지를 중복 제출할 수 없습니다", en: "The same option cannot be submitted twice" },
  "routes.sessions.singleAnswerOnly": {
    ko: "{n}번째 질문은 선택지 하나 또는 직접 입력 하나만 제출할 수 있습니다",
    en: "Question {n} accepts either one option or one custom answer",
  },
  "routes.sessions.answerEmpty": { ko: "{n}번째 질문에 답이 없습니다", en: "Question {n} has no answer" },

  "routes.providerCredentials.invalidKey": {
    ko: "API 키 형식이 맞지 않아요. 발급받은 키를 그대로 붙여 넣어 주세요.",
    en: "The API key format is not valid. Paste the key exactly as issued.",
  },
  "routes.providerCredentials.keyMissing": { ko: "저장된 API 키가 없어요. 키를 먼저 저장해 주세요", en: "No API key is saved. Save a key first" },
  "routes.providerCredentials.modeInvalid": { ko: "인증 방식이 올바르지 않아요", en: "Invalid authentication mode" },
  "routes.providerCredentials.notSupported": { ko: "이 AI 서비스는 인증 방식을 고르지 않아요", en: "This service has no authentication mode to choose" },


  // fs
  "routes.fs.readFailed": { ko: "경로를 읽을 수 없어요", en: "Could not read the path" },

  // push
  "routes.push.invalidSubscription": {
    ko: "유효한 구독(https 푸시서비스 endpoint + keys) 필요",
    en: "A valid subscription (https push service endpoint + keys) is required",
  },
  "routes.push.endpointRequired": { ko: "endpoint(문자열) 필요", en: "endpoint (string) required" },

  // 검색
  "routes.review.readFailed": { ko: "작업 검토 내용을 읽을 수 없어요", en: "Could not read the work review" },
  "routes.review.saveFailed": { ko: "검토 완료 위치를 저장할 수 없어요", en: "Could not save the review position" },
  "routes.review.undoConflict": { ko: "다른 기기에서 처리되어 되돌리지 못했어요", en: "Someone else changed this review, so it could not be undone" },
  "routes.files.pathInvalid": { ko: "이 폴더 안의 파일이 아니에요", en: "That file is not inside the working folder" },
  "routes.files.notFound": { ko: "파일이 없어요", en: "File not found" },
  "routes.files.notDir": { ko: "폴더가 아니에요", en: "That is not a folder" },
  "routes.files.notFile": { ko: "파일이 아니에요", en: "That is not a file" },
  "routes.files.readFailed": { ko: "파일을 읽지 못했어요", en: "Could not read the file" },
  "routes.review.pathInvalid": { ko: "이 세션에서 바뀐 파일이 아니에요", en: "That file was not changed in this session" },
  "routes.review.seqInvalid": { ko: "seq가 올바르지 않아요", en: "seq is invalid" },
  "routes.search.failed": { ko: "검색에 실패했어요", en: "Search failed" },

  // 로케일
  "routes.autoResume.atInvalid": { ko: "시간은 지금부터 31일 안이어야 해요", en: "The time must be within the next 31 days" },
  "routes.autoResume.textInvalid": { ko: "메시지는 1~2000자여야 해요", en: "The text must be 1 to 2000 characters" },
  "routes.autoResume.nothing": { ko: "바꿀 시간이나 메시지가 필요해요", en: "A time or text to change is required" },
  "routes.autoResume.notFound": { ko: "자동 재개 예약이 없어요", en: "There is no auto-resume reservation" },
  "routes.handoff.focusTooLong": { ko: "입력한 내용은 4000자 이하여야 해요", en: "The focus text must be 4000 characters or fewer" },
  "routes.handoff.bodyInvalid": { ko: "요청 값의 형식이 맞지 않습니다", en: "A request value has the wrong type" },
  "routes.handoff.busy": { ko: "작업 중이거나 응답을 기다리는 중이라 지금은 넘길 수 없어요", en: "This session is working or waiting for a reply, so it cannot be handed off now" },
  "routes.handoff.already": { ko: "이미 넘기는 중이에요", en: "A handoff is already in progress" },
  "routes.handoff.providerUnknown": { ko: "받을 AI를 찾을 수 없어요", en: "The receiving AI was not found" },
  "routes.handoff.folderMissing": { ko: "받을 폴더를 열 수 없어요", en: "The receiving folder cannot be opened" },
  "routes.handoff.writing": { ko: "인계서를 쓰는 중이라 지울 수 없어요. 멈추려면 멈추기 버튼을 누르세요", en: "The handoff is being written and cannot be removed. Use the stop button to stop it" },
  "routes.handoff.reasonFailed": { ko: "인계서를 쓰는 턴이 글 없이 끝났거나 실패했다", en: "The turn that was to write the handoff ended without text or failed" },
  "routes.handoff.reasonLimit": { ko: "사용 한도에 막혀 세 번 시도해도 인계서를 받지 못했다", en: "The usage limit blocked three attempts and no handoff was received" },
  "routes.handoff.createFailed": { ko: "새 세션을 만들지 못했어요. 아래 글을 복사해 쓰세요", en: "The new session could not be created. Copy the text below" },
  "routes.reviewRequest.title": { ko: "검토: {name}", en: "Review: {name}" },
  "routes.reviewRequest.bodyInvalid": { ko: "검토할 AI를 골라야 해요", en: "Choose the AI to review" },
  "routes.reviewRequest.busy": { ko: "작업 중이거나 응답을 기다리는 중이라 지금은 검토를 맡길 수 없어요", en: "This session is working or waiting for a reply, so a review cannot be requested now" },
  "routes.reviewRequest.nothingToReview": { ko: "검토할 변경이 없어요", en: "There are no changes to review" },
  "routes.reviewRequest.folderMissing": { ko: "작업 폴더를 열 수 없어요", en: "The working folder cannot be opened" },
  "routes.reviewRequest.providerUnknown": { ko: "검토할 AI를 찾을 수 없어요", en: "The reviewing AI was not found" },
  "routes.reviewRequest.rules": {
    ko: "너는 다른 세션이 한 작업을 검토한다.\n\n규칙\n- 파일을 만들거나 고치거나 지우지 않는다. 읽기와 상태를 바꾸지 않는 조회만 한다.\n- 변경 내용은 이 폴더에서 직접 읽는다. git 저장소면 `git status`와 `git diff`를 쓰고, 이미 커밋됐으면 `git log`와 `git show`를 쓴다. 저장소가 아니면 파일을 연다.\n- 비밀 파일(.env 등)은 열지 않는다.\n- 찾을 것은 세 가지다: 버그와 깨질 경우, 사람의 요청과 다른 변경, 빠진 것(시험, 호출처, 오류 처리).\n- 결과는 심각한 순서로 `파일:줄`과 이유를 붙여 쓴다. 문제가 없으면 없다고 쓴다. 추측은 추측이라고 표시한다.",
    en: "You are reviewing work that another session did.\n\nRules\n- Do not create, edit, or delete files. Only read files and run lookups that do not change state.\n- Read the changes yourself in this folder. In a git repository use `git status` and `git diff`; if the work is already committed, use `git log` and `git show`. If it is not a repository, open the files.\n- Do not open secret files (.env and the like).\n- Look for three things: bugs and cases that break, changes that differ from what the person asked, and what is missing (tests, call sites, error handling).\n- Write the findings in order of severity, each with `file:line` and the reason. If there is no problem, say so. Mark guesses as guesses.",
  },
  "routes.reviewRequest.previous": { ko: "이전 세션", en: "Previous session" },
  "routes.reviewRequest.folder": { ko: "작업 폴더", en: "Working folder" },
  "routes.reviewRequest.baseCommit": { ko: "기준 커밋", en: "Base commit" },
  "routes.reviewRequest.gitFolder": { ko: "git 저장소다", en: "This is a git repository" },
  "routes.reviewRequest.plainFolder": { ko: "git 저장소가 아니다", en: "This is not a git repository" },
  "routes.reviewRequest.userTexts": { ko: "사람의 최근 말 (원문)", en: "Recent messages from the person (verbatim)" },
  "routes.reviewRequest.files": { ko: "바뀐 파일 (세션 기록)", en: "Changed files (session record)" },
  "routes.reviewRequest.filesMore": { ko: "외 {n}개", en: "and {n} more" },
  "routes.reviewRequest.failed": { ko: "실패한 채 끝난 명령", en: "Commands that ended in failure" },
  "routes.reviewRequest.todos": { ko: "남은 할 일", en: "Open to-dos" },
  "routes.reviewRequest.partial": { ko: "기록이 길어 앞부분이 빠졌다.", en: "The record is long, so the earlier part is missing." },
  "routes.search.summarySettingInvalid": { ko: "enabled는 true/false여야 합니다", en: "enabled must be a boolean" },
  "routes.backgroundModel.providerInvalid": { ko: "등록된 AI 서비스를 지정하세요", en: "Specify a registered AI service" },
  "routes.backgroundModel.invalid": { ko: "서비스 또는 모델 형식이 올바르지 않아요", en: "Invalid service or model format" },
  "routes.project.commandBusy": { ko: "이미 실행 중인 명령이 있어요", en: "A command is already running" },
  "routes.project.bodyInvalid":{ ko: "요청 내용이 올바르지 않아요", en: "The request body is invalid" },
  "routes.project.notGit": { ko: "Git 저장소가 아니에요", en: "This folder is not a Git repository" },
  "routes.project.messageEmpty": { ko: "커밋 메시지를 입력하세요", en: "Enter a commit message" },
  "routes.project.nothingStaged": { ko: "커밋할 스테이징된 변경이 없어요", en: "There are no staged changes to commit" },
  "routes.project.protectedPath": { ko: "보호된 파일이라 되돌릴 수 없어요", en: "This protected file cannot be discarded" },
  "routes.project.discardFailed": { ko: "변경을 되돌리지 못했어요", en: "Could not discard the changes" },
  "routes.project.gitFailed": { ko: "Git 명령이 실패했어요", en: "The Git command failed" },
  "routes.project.readFailed": { ko: "프로젝트 변경 내용을 읽을 수 없어요", en: "Could not read the project changes" },
  "routes.autoResume.settingsInvalid": { ko: "enabled는 true/false, text는 2000자 이하 문자열이어야 합니다", en: "enabled must be a boolean and text a string up to 2000 characters" },
  "routes.idleSleep.invalid": { ko: "minutes는 0, 15, 30, 60 중 하나여야 합니다", en: "minutes must be one of 0, 15, 30, 60" },
  "routes.locale.invalid": { ko: "locale은 'ko' 또는 'en'이어야 합니다", en: "locale must be 'ko' or 'en'" },
  // 터미널 뷰 — 막힘 사유 코드가 그대로 키다. 문구에 provider·프로그램 이름을 넣지 않는다.
  "routes.terminal.busy": { ko: "작업이 진행 중이라 터미널로 넘어갈 수 없어요. 끝난 뒤에 다시 시도하세요.", en: "The session is working, so it cannot switch to the terminal yet. Try again after it finishes." },
  "routes.terminal.waiting": { ko: "답을 기다리는 카드가 있어 터미널로 넘어갈 수 없어요. 먼저 답해 주세요.", en: "A card is waiting for your answer, so the session cannot switch to the terminal. Answer it first." },
  "routes.terminal.background": { ko: "뒤에서 도는 작업이 있어 터미널로 넘어갈 수 없어요. 끝난 뒤에 다시 시도하세요.", en: "Background work is running, so the session cannot switch to the terminal yet." },
  "routes.terminal.no_resume_key": { ko: "아직 이어갈 대화 기록이 없어 터미널로 넘어갈 수 없어요. 먼저 한 번 대화해 주세요.", en: "There is no conversation to continue yet, so the session cannot switch to the terminal. Send a message first." },
  "routes.terminal.archived": { ko: "보관된 세션이에요. 보관을 해제한 뒤 터미널로 넘어가세요.", en: "This session is archived. Unarchive it before switching to the terminal." },
  "routes.terminal.isolated": { ko: "격리된 세션은 터미널로 넘어갈 수 없어요.", en: "An isolated session cannot switch to the terminal." },
  "routes.terminal.handoff": { ko: "새 세션으로 넘기는 중이라 터미널로 넘어갈 수 없어요.", en: "A handoff is in progress, so the session cannot switch to the terminal." },
  "routes.terminal.auto_resume": { ko: "자동 재개가 예약되어 있어 터미널로 넘어갈 수 없어요. 예약을 취소한 뒤 시도하세요.", en: "An automatic resume is scheduled, so the session cannot switch to the terminal. Cancel it first." },
  "routes.terminal.transitioning": { ko: "터미널로 넘어가거나 돌아오는 중이에요. 잠시 뒤에 다시 시도하세요.", en: "The terminal is starting or stopping. Try again in a moment." },
  "routes.terminal.limit": { ko: "열 수 있는 터미널 수를 넘었어요. 다른 터미널을 닫은 뒤 시도하세요.", en: "Too many terminals are open. Close another one first." },
  "routes.terminal.unavailable": { ko: "이 서버에서는 터미널을 쓸 수 없어요.", en: "The terminal is not available on this server." },
  "routes.terminal.history_unavailable": { ko: "대화 기록을 읽지 못해 터미널로 넘어가지 못했어요.", en: "Could not read the conversation record, so the terminal did not start." },
  "routes.terminal.launch_failed": { ko: "터미널을 시작하지 못했어요.", en: "Could not start the terminal." },
  "routes.terminal.terminal_active": { ko: "터미널을 쓰는 중이라 이 작업은 할 수 없어요. 터미널에서 돌아온 뒤 시도하세요.", en: "The session is in the terminal, so this action is unavailable. Return from the terminal first." },
  "routes.terminal.terminal_inactive": { ko: "터미널이 열려 있지 않아요.", en: "The terminal is not open." },
  "routes.terminal.input_gap": { ko: "입력 순서가 맞지 않아요. 터미널을 다시 연결하세요.", en: "Input arrived out of order. Reconnect to the terminal." },
  "routes.terminal.badRequest": { ko: "요청 값이 올바르지 않아요", en: "Invalid request" },
  "routes.terminal.not_participant": { ko: "이 기기는 터미널에 다시 연결해야 해요", en: "This device must reconnect to the terminal" },
  "routes.terminal.inputTooLarge": { ko: "한 번에 보낼 수 있는 입력이 너무 커요", en: "The input is too large to send at once" },
  "routes.terminal.failed": { ko: "터미널 요청을 처리하지 못했어요", en: "Could not handle the terminal request" },
};
