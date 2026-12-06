/**
 * 오버레이 열림 판정 — 파일 보기 등 어떤 창이 떠 있어도 전역 단축키(Esc 중단 포함)가 관통하지 않는지 본다.
 * 실행: npx tsx web/test/overlayOpen.test.ts
 */
import { getState } from '../src/lib/store'
import { overlayOpen } from '../src/components/shell/useGlobalShortcuts'

let fail = 0
const check = (ok: boolean, label: string) => { if (!ok) fail++; console.log(`  ${ok ? '✅' : '❌'} ${label}`) }

const base = getState()
check(!overlayOpen(base), '아무 창도 없으면 닫힘')
const cases: Record<string, object> = {
  fileViewer: { fileViewer: { sessionId: 's1' } },
  dialog: { dialog: {} },
  handoffSheet: { handoffSheet: {} },
  renameTarget: { renameTarget: {} },
  searchOpen: { searchOpen: true },
  brainOpen: { brainOpen: true },
  settingsOpen: { settingsOpen: true },
  shortcutsOpen: { shortcutsOpen: true },
  modalOpen: { modalOpen: true },
  deleteTarget: { deleteTarget: {} },
  providerAuth: { providerAuth: { ...base.providerAuth, open: true } },
}
for (const [name, patch] of Object.entries(cases)) check(overlayOpen({ ...base, ...patch } as typeof base), `${name}가 열리면 열림으로 본다`)
console.log(fail === 0 ? '✅ overlayOpen 통과' : `❌ ${fail}건 실패`)
process.exit(fail === 0 ? 0 : 1)
