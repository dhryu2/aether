/**
 * 독립 창(PWA) 설치 상태 관리 시험 — 브라우저 없이 가짜 이벤트 대상으로 검증한다.
 *   실행: npx tsx web/test/pwaInstall.test.ts
 */
import { createPwaInstallController, type BeforeInstallPromptEvent, type PwaEventTarget } from '../src/lib/pwaInstall'

let pass = 0
let fail = 0
function check(ok: boolean, label: string, detail?: unknown) {
  if (ok) { pass++; console.log(`  ✅ ${label}`) }
  else { fail++; console.log(`  ❌ ${label}${detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`) }
}

function fakeTarget() {
  const map = new Map<string, Set<EventListener>>()
  const target: PwaEventTarget = {
    addEventListener(type, fn) {
      let set = map.get(type)
      if (!set) { set = new Set(); map.set(type, set) }
      set.add(fn)
    },
    removeEventListener(type, fn) {
      map.get(type)?.delete(fn)
    },
  }
  const dispatch = (type: string, ev: Event) => {
    for (const fn of [...(map.get(type) ?? [])]) fn(ev)
  }
  return { target, dispatch }
}

function fakeInstallEvent(outcome: 'accepted' | 'dismissed') {
  let prevented = false
  let prompted = 0
  const ev = {
    preventDefault() { prevented = true },
    async prompt() { prompted++ },
    userChoice: Promise.resolve({ outcome }),
  } as unknown as BeforeInstallPromptEvent
  return { ev, get prevented() { return prevented }, get prompted() { return prompted } }
}

async function main() {
  console.log('──────── 기본 상태 및 이벤트 캡처 ────────')
  {
    const { target, dispatch } = fakeTarget()
    const ctrl = createPwaInstallController(target, () => false)
    let notified = 0
    ctrl.subscribe(() => { notified++ })
    ctrl.install()
    check(!ctrl.getSnapshot().standalone && !ctrl.getSnapshot().canPrompt && !ctrl.getSnapshot().installed, '초기 상태는 안내 전용')

    const inst = fakeInstallEvent('accepted')
    dispatch('beforeinstallprompt', inst.ev)
    check(inst.prevented, 'beforeinstallprompt의 기본 동작을 막고 이벤트를 보관한다')
    check(ctrl.getSnapshot().canPrompt && notified === 1, 'canPrompt가 true가 되고 구독자에게 알린다', { snap: ctrl.getSnapshot(), notified })

    const res = await ctrl.prompt()
    check(res === 'accepted' && inst.prompted === 1, 'prompt()가 대화상자를 열고 수락 결과를 돌려준다', { res, prompted: inst.prompted })
    check(!ctrl.getSnapshot().canPrompt && ctrl.getSnapshot().installed && !ctrl.getSnapshot().prompting, '수락 후 이벤트가 비워지고 installed가 true다', ctrl.getSnapshot())

    const again = await ctrl.prompt()
    check(again === 'unavailable', '같은 이벤트는 두 번 호출할 수 없다', again)
    ctrl.dispose()
  }

  console.log('\n──────── 거절 후 비우기 및 appinstalled ────────')
  {
    const { target, dispatch } = fakeTarget()
    const ctrl = createPwaInstallController(target, () => false)
    ctrl.install()

    const inst = fakeInstallEvent('dismissed')
    dispatch('beforeinstallprompt', inst.ev)
    const res = await ctrl.prompt()
    check(res === 'dismissed' && !ctrl.getSnapshot().canPrompt && !ctrl.getSnapshot().installed, '거절해도 사용한 이벤트는 비운다', ctrl.getSnapshot())

    const inst2 = fakeInstallEvent('dismissed')
    dispatch('beforeinstallprompt', inst2.ev)
    check(ctrl.getSnapshot().canPrompt, '브라우저가 새 이벤트를 보내면 다시 활성화된다')
    dispatch('appinstalled', {} as Event)
    check(!ctrl.getSnapshot().canPrompt && ctrl.getSnapshot().installed, '외부(주소창)에서 설치해도 installed가 되고 이벤트를 비운다', ctrl.getSnapshot())
    ctrl.dispose()
  }

  console.log('\n──────── 이미 독립 창으로 실행 중 ────────')
  {
    const { target } = fakeTarget()
    const ctrl = createPwaInstallController(target, () => true)
    ctrl.install()
    check(ctrl.getSnapshot().standalone === true, 'standalone()이 true면 standalone 상태다')
    ctrl.dispose()
  }

  console.log(`\n${fail === 0 ? '✅' : '❌'} pwaInstall: ${pass} PASS / ${fail} FAIL`)
  process.exit(fail === 0 ? 0 : 1)
}

void main()
