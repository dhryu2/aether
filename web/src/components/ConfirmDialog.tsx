// 범용 확인 창. 스토어(s.dialog)가 열고, 취소와 실행 버튼이 있다.
//   Esc·막 클릭 = 취소. 여는 순간 초점 = 취소. 겹침은 최상위라 다른 창 위에 뜬다.
//   onConfirm·secondary가 Promise를 돌려주면 끝날 때까지 버튼에 스피너를 보이고 창을 유지한다.
import { useRef, useState } from 'react'
import { actions, useStore, type DialogState } from '../lib/store'
import { errMsg } from '../lib/errors'
import { useT } from '../lib/i18n'
import { C, Z } from '../design/tokens'
import { AlertDialogBody, ModalCard, ModalShell } from './ui'

function isPromiseLike(v: unknown): v is PromiseLike<unknown> {
  return typeof v === 'object' && v !== null && typeof (v as { then?: unknown }).then === 'function'
}

export function ConfirmDialog() {
  const d = useStore().dialog
  if (!d) return null
  return <ConfirmWindow key={`${d.title}\n${d.message}`} d={d} />
}

function ConfirmWindow({ d }: { d: DialogState }) {
  const t = useT()
  const safeRef = useRef<HTMLButtonElement>(null)
  const [busy, setBusy] = useState<'confirm' | 'secondary' | null>(null)
  const [error, setError] = useState('')

  const close = () => {
    if (!busy) actions.closeDialog()
  }

  const invoke = (kind: 'confirm' | 'secondary', fn?: () => void | Promise<unknown>) => {
    if (busy) return
    if (!fn) {
      actions.closeDialog()
      return
    }
    setError('')
    let res: void | Promise<unknown>
    try {
      res = fn()
    } catch (e) {
      setError(errMsg(e))
      return
    }
    if (!isPromiseLike(res)) {
      actions.closeDialog()
      return
    }
    setBusy(kind)
    void Promise.resolve(res).then(
      () => {
        setBusy(null)
        actions.closeDialog()
      },
      (e: unknown) => {
        setBusy(null)
        setError(errMsg(e))
      },
    )
  }

  return (
    <ModalShell onClose={close} zIndex={Z.root.dialog} initialFocusRef={safeRef}>
      <ModalCard variant="alert" data-window="confirm">
        <AlertDialogBody
          tone={d.tone}
          title={d.title}
          message={d.message}
          extra={
            error ? (
              <div role="alert" style={{ marginTop: 10, fontSize: 13, lineHeight: 1.45, color: C.del }}>
                {error}
              </div>
            ) : undefined
          }
          confirmLabel={d.confirmLabel ?? t('common.confirm')}
          cancelLabel={t('common.cancel')}
          busy={busy ?? false}
          onConfirm={() => invoke('confirm', d.onConfirm)}
          onCancel={close}
          safeRef={safeRef}
          secondary={
            d.secondary && {
              label: d.secondary.label,
              onClick: () => invoke('secondary', d.secondary?.onClick),
            }
          }
        />
      </ModalCard>
    </ModalShell>
  )
}
