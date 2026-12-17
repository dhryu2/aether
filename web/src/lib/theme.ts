// 화면 테마 — 기기 설정을 따르거나(system) 밝게·어둡게로 고정한다.
//   고른 값은 이 기기의 localStorage에만 둔다(기기마다 화면 사정이 달라서 서버에 올리지 않는다).
//   첫 그리기 전 적용은 index.html이 동기로 불러오는 public/theme-init.js가 같은 키로 한다. 늦게 적용하면 다른 색이 한 번 번쩍인다.
//   색 값은 index.css가 html의 data-theme 속성을 보고 고른다. 이 파일은 그 속성만 바꾼다.
import { useSyncExternalStore } from 'react'
import { createStorageErrorReporter } from './errors'

export type ThemePref = 'system' | 'light' | 'dark'
export const THEME_PREFS: readonly ThemePref[] = ['system', 'light', 'dark']
export const THEME_KEY = 'aether.theme'
const DARK_QUERY = '(prefers-color-scheme: dark)'

const readFailure = createStorageErrorReporter({ component: 'storage', operation: 'web.theme.read' })
const writeFailure = createStorageErrorReporter({ component: 'storage', operation: 'web.theme.write' })
const listeners = new Set<() => void>()

/** 저장된 글자를 테마로. 모르는 값은 기기 설정을 따른다. */
export function parseTheme(raw: string | null | undefined): ThemePref {
  return raw === 'light' || raw === 'dark' ? raw : 'system'
}

function loadTheme(): ThemePref {
  try {
    const pref = parseTheme(localStorage.getItem(THEME_KEY))
    readFailure.reset()
    return pref
  } catch (error) {
    readFailure.report(error)
    return 'system'
  }
}

let pref: ThemePref = loadTheme()

export function getTheme(): ThemePref {
  return pref
}

/** html에 속성을 건다. system이면 속성을 지워 index.css의 기기 설정 규칙이 고르게 한다. */
export function applyTheme(p: ThemePref, root: { dataset: DOMStringMap } = document.documentElement): void {
  if (p === 'system') delete root.dataset.theme
  else root.dataset.theme = p
}

export function setTheme(p: ThemePref): void {
  pref = p
  try {
    if (p === 'system') localStorage.removeItem(THEME_KEY)
    else localStorage.setItem(THEME_KEY, p)
    writeFailure.reset()
  } catch (error) {
    writeFailure.report(error) // 저장 불가 — 이 탭에서만 적용된다
  }
  applyTheme(p)
  for (const l of listeners) l()
}

/** 지금 실제로 보이는 테마. 고정했으면 그 값, 아니면 기기 설정. */
export function getEffectiveTheme(): 'light' | 'dark' {
  if (pref !== 'system') return pref
  return typeof window !== 'undefined' && window.matchMedia(DARK_QUERY).matches ? 'dark' : 'light'
}

function subscribe(l: () => void) {
  listeners.add(l)
  const mq = window.matchMedia(DARK_QUERY)
  mq.addEventListener('change', l)
  return () => {
    listeners.delete(l)
    mq.removeEventListener('change', l)
  }
}

export function useThemePref(): ThemePref {
  return useSyncExternalStore(subscribe, getTheme, getTheme)
}

/** 코드 강조처럼 CSS 변수로 못 바꾸는 곳이 실제 테마를 따라가게 한다. */
export function useEffectiveTheme(): 'light' | 'dark' {
  return useSyncExternalStore(subscribe, getEffectiveTheme, () => 'light')
}
