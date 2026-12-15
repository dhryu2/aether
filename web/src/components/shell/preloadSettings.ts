import type { ComponentType } from 'react'
// 설정 창 모듈 받기. 열 때 받기와 미리 받기가 같은 로더를 쓴다(한 번 받으면 브라우저가 기억한다).
let ready: ComponentType | null = null
/** 받기가 끝난 설정 창. lazy를 거치면 받은 뒤에도 첫 그리기가 비어 줌 모핑이 창을 못 찾는다. */
export const settingsReady = () => ready
export const loadSettings = () => import('../SettingsModal').then((m) => {
  ready = m.SettingsModal
  return { default: m.SettingsModal }
})

/** 줌 모핑이 창을 바로 찾으려면 첫 열기에서 받는 시간이 없어야 한다. 실패는 실제로 열 때 다시 다룬다. */
export function preloadSettings() {
  void loadSettings().catch(() => {})
}
