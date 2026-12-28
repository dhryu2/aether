// 독립 창(PWA) 설치 상태. 부팅 시점에 beforeinstallprompt·appinstalled를 잡아 두어
// React 마운트 전에 이벤트가 지나가도 놓치지 않는다.
import { useSyncExternalStore } from 'react'
import { standalone } from './edgeSwipe'

export interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

export interface PwaInstallState {
  /** 이미 독립 창으로 실행 중인지 */
  standalone: boolean
  /** 브라우저 설치 대화상자를 바로 띄울 수 있는지 */
  canPrompt: boolean
  /** 설치 대화상자가 열려 응답을 기다리는 중인지 */
  prompting: boolean
  /** 이번 탭에서 설치를 마쳤는지 */
  installed: boolean
}

export interface PwaEventTarget {
  addEventListener(type: string, listener: EventListener): void
  removeEventListener(type: string, listener: EventListener): void
}

export function createPwaInstallController(
  target: PwaEventTarget | null,
  checkStandalone: () => boolean,
) {
  let deferred: BeforeInstallPromptEvent | null = null
  let installed = false
  let prompting = false
  let attached = false
  const listeners = new Set<() => void>()

  const build = (): PwaInstallState => ({
    standalone: checkStandalone(),
    canPrompt: deferred !== null,
    prompting,
    installed,
  })
  let snapshot: PwaInstallState = build()

  const emit = () => {
    const next = build()
    if (
      next.standalone === snapshot.standalone &&
      next.canPrompt === snapshot.canPrompt &&
      next.prompting === snapshot.prompting &&
      next.installed === snapshot.installed
    ) {
      return
    }
    snapshot = next
    for (const fn of listeners) fn()
  }

  const onBeforeInstallPrompt: EventListener = (ev) => {
    ev.preventDefault()
    deferred = ev as BeforeInstallPromptEvent
    emit()
  }

  const onAppInstalled: EventListener = () => {
    deferred = null
    prompting = false
    installed = true
    emit()
  }

  return {
    install(): void {
      if (attached || !target) return
      attached = true
      target.addEventListener('beforeinstallprompt', onBeforeInstallPrompt)
      target.addEventListener('appinstalled', onAppInstalled)
      emit()
    },
    dispose(): void {
      if (!attached || !target) return
      attached = false
      target.removeEventListener('beforeinstallprompt', onBeforeInstallPrompt)
      target.removeEventListener('appinstalled', onAppInstalled)
    },
    getSnapshot(): PwaInstallState {
      return snapshot
    },
    subscribe(fn: () => void): () => void {
      listeners.add(fn)
      return () => { listeners.delete(fn) }
    },
    async prompt(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
      const ev = deferred
      if (!ev || prompting) return 'unavailable'
      // 브라우저는 같은 이벤트를 한 번만 쓸 수 있으므로 호출 전에 비운다.
      deferred = null
      prompting = true
      emit()
      try {
        await ev.prompt()
        const choice = await ev.userChoice
        if (choice.outcome === 'accepted') installed = true
        return choice.outcome
      } catch {
        return 'dismissed'
      } finally {
        prompting = false
        emit()
      }
    },
  }
}

const defaultController = createPwaInstallController(
  typeof window !== 'undefined' ? window : null,
  () => (typeof window !== 'undefined' ? standalone() : false),
)

export function installPwaListener(): void {
  defaultController.install()
}

export function promptPwaInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  return defaultController.prompt()
}

export function usePwaInstall(): PwaInstallState {
  return useSyncExternalStore(defaultController.subscribe, defaultController.getSnapshot)
}
