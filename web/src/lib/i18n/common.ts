// 공용(범용) 문자열 — 여러 컴포넌트가 공유하는 단어. 특정 화면 전용은 각 네임스페이스 파일로.
import type { Dict } from './types'

export const common: Dict = {
  'common.close': { ko: '닫기', en: 'Close' },
  'common.cancel': { ko: '취소', en: 'Cancel' },
  'common.confirm': { ko: '확인', en: 'OK' },
  'reauth.title': { ko: '비밀번호를 다시 확인해요', en: 'Confirm your password' },
  'reauth.remote': { ko: '「{name}」 서버의 비밀번호를 넣어 주세요.', en: 'Enter the password for “{name}”.' },
  'reauth.body': { ko: '중요한 작업이라 비밀번호를 한 번 더 확인해요. 확인 후 5분 동안은 다시 묻지 않아요.', en: 'This is an important action, so we ask for your password once more. We will not ask again for 5 minutes.' },
  'reauth.label': { ko: '비밀번호', en: 'Password' },
  'reauth.wrong': { ko: '비밀번호가 맞지 않아요. 다시 입력해 주세요.', en: 'The password is not right. Please try again.' },
  'reauth.tooMany': { ko: '시도가 너무 많아요. {n}초 뒤에 다시 시도해 주세요.', en: 'Too many attempts. Try again in {n} seconds.' },
  'reauth.failed': { ko: '확인하지 못했어요. 연결을 확인하고 다시 시도해 주세요.', en: 'Could not verify. Check your connection and try again.' },
  'reauth.passkeyConfirm': { ko: '패스키로 확인', en: 'Confirm with a passkey' },
  'reauth.passkeyFailed': { ko: '패스키로 확인하지 못했어요. 다시 시도하거나 비밀번호를 입력해 주세요.', en: 'Could not confirm with the passkey. Try again or enter your password.' },
  'common.save': { ko: '저장', en: 'Save' },
  'common.start': { ko: '시작', en: 'Start' },
  'common.restart': { ko: '재시작', en: 'Restart' },
  'common.refresh': { ko: '새로고침', en: 'Refresh' },
  'common.loadFailed': { ko: '화면을 불러오지 못했어요. 연결을 확인하고 다시 열어 주세요.', en: 'Could not load this screen. Check your connection and open it again.' },
  'common.copyFailed': { ko: '복사하지 못했어요. 직접 선택해서 복사해 주세요.', en: "Couldn't copy. Select the text and copy it yourself." },
  'common.loading': { ko: '불러오는 중…', en: 'Loading…' },
  'common.delete': { ko: '삭제', en: 'Delete' },
}
