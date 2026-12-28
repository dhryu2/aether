// 도움말 탭 선택과 브리프 시작 신호.
import { actions, getState } from '../src/lib/store'

let failed = 0
const check = (cond: boolean, label: string) => {
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}`)
  if (!cond) failed++
}

actions.openShortcuts('guide')
check(getState().shortcutsOpen && getState().shortcutsTab === 'guide', '탭을 주면 그 탭으로 연다')
actions.closeShortcuts()
actions.openShortcuts()
check(getState().shortcutsTab === 'shortcuts', '생략하면 단축키 탭으로 연다')
actions.closeShortcuts()

actions.startBrief('s1')
check(getState().composerBrief?.id === 's1' && typeof getState().composerBrief?.nonce === 'number', '브리프 시작 신호는 대상 세션을 담는다')

process.exit(failed ? 1 : 0)
