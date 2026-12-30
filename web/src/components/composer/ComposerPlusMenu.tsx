import { useRef, useState, type ReactNode } from 'react'
import { Check, Clock, FolderOpen, ListChecks, Paperclip, Plus } from 'lucide-react'
import { C, R } from '../../design/tokens'
import { useDismiss } from '../../lib/hooks'
import { useT } from '../../lib/i18n'
import { ACCEPT_ALL } from '../../lib/attachments'
import { PopoverSurface } from '../ui'

// 입력창 아랫줄 왼쪽의 ＋ 버튼. 누르면 위로 작은 메뉴가 열린다 — 파일 첨부·파일 보기·브리프 모드.
//   한때 첨부·코드 상자·마이크·즐겨찾기가 글 칸과 한 줄에 나란히 있어서, 폰에서는 글 칸이 손가락 두 개 폭으로 줄었다.
//   자주 누르지 않는 동작을 이 버튼 뒤로 모았다. 붙여넣기·끌어 놓기 첨부와 ``` 뒤 Shift+Enter 코드 상자는 메뉴 없이 된다.
//   숨은 <input type=file>은 메뉴 밖에 둔다. 메뉴가 닫힌 뒤에도 파일 고르기 창의 결과를 받아야 해서다.
export function ComposerPlusMenu({ attachDisabled, size, onFiles, onBrowse, briefMode, onToggleBrief, scheduleDisabled = false, onSchedule }: {
  attachDisabled: boolean
  /** 버튼 한 변(px). */
  size: number
  onFiles: (files: File[]) => void
  /** 작업 폴더 파일 열어 보기(읽기 전용). */
  onBrowse: () => void
  /** 다음 한 번을 브리프로 보내는 모드가 켜져 있는가. */
  briefMode: boolean
  onToggleBrief: () => void
  /** 예약 전송 비활성화 여부(로딩 중 등). */
  scheduleDisabled?: boolean
  /** 예약 전송 입력 막대 열기. */
  onSchedule?: () => void
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const boxRef = useRef<HTMLDivElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  useDismiss(boxRef, () => setOpen(false), open)
  // 파일 보기는 첨부가 꽉 찼어도 열 수 있어야 하므로 ＋ 버튼 자체는 막지 않고 파일 첨부 항목만 비활성화한다.

  return (
    <div ref={boxRef} style={{ position: 'relative', flexShrink: 0 }}>
      <input
        ref={fileRef}
        type="file"
        accept={ACCEPT_ALL}
        multiple
        hidden
        onChange={(e) => {
          onFiles(Array.from(e.target.files ?? []))
          e.target.value = '' // 같은 파일 재선택 허용
        }}
      />
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label={t('composer.plus.aria')}
        title={t('composer.plus.title')}
        aria-haspopup="menu"
        aria-expanded={open}
        data-composer-plus
        className="attach-btn plus-btn hit-44 inline-flex items-center justify-center"
        style={{ width: size, height: size, borderRadius: R.full, flexShrink: 0 }}
      >
        <Plus size={20} />
      </button>
      {open && (
        <PopoverSurface role="menu" direction="up" align="left" minWidth={208}>
          <div className="flex flex-col" style={{ padding: 6 }}>
            <PlusItem
              icon={<Paperclip size={17} />}
              label={t('composer.attachButton.aria')}
              hint={t('composer.plus.attachHint')}
              disabled={attachDisabled}
              onClick={() => {
                setOpen(false)
                fileRef.current?.click()
              }}
            />
            <PlusItem
              icon={<FolderOpen size={17} />}
              label={t('composer.plus.browseLabel')}
              hint={t('composer.plus.browseHint')}
              disabled={false}
              onClick={() => {
                setOpen(false)
                onBrowse()
              }}
            />
            <PlusItem
              icon={<ListChecks size={17} />}
              label={t('composer.send.brief')}
              hint={t('composer.send.briefSub')}
              disabled={false}
              checked={briefMode}
              onClick={() => {
                setOpen(false)
                onToggleBrief()
              }}
            />
            {onSchedule && (
              <PlusItem
                icon={<Clock size={17} />}
                label={t('composer.schedule.title')}
                hint={t('composer.schedule.hint')}
                disabled={scheduleDisabled}
                onClick={() => {
                  setOpen(false)
                  onSchedule()
                }}
              />
            )}
          </div>
        </PopoverSurface>
      )}
    </div>
  )
}

function PlusItem({ icon, label, hint, disabled, checked, onClick }: {
  icon: ReactNode
  label: string
  /** 둘째 줄 — 무엇을 넣는지, 또는 버튼 말고 같은 일을 하는 방법. */
  hint: string
  disabled: boolean
  /** 켜고 끄는 항목이면 지금 상태. 켜져 있으면 오른쪽에 체크를 그린다. */
  checked?: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      role={checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
      aria-checked={checked}
      disabled={disabled}
      onClick={onClick}
      className="menu-row flex w-full items-center text-left"
      style={{ gap: 10, minHeight: 44, padding: '6px 10px', borderRadius: R.sm, color: disabled ? C.label4 : C.label }}
    >
      <span style={{ display: 'inline-flex', color: disabled ? C.label4 : C.label2, flexShrink: 0 }}>{icon}</span>
      <span className="flex min-w-0 flex-col">
        <span style={{ fontSize: 14, fontWeight: 500, lineHeight: 1.3 }}>{label}</span>
        <span style={{ fontSize: 12, color: C.label3, lineHeight: 1.3, whiteSpace: 'nowrap' }}>{hint}</span>
      </span>
      {checked && <Check size={17} aria-hidden style={{ marginLeft: 'auto', flexShrink: 0, color: C.tint }} />}
    </button>
  )
}
