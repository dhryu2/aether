import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import { ChevronDown } from 'lucide-react'
import { C, R } from '../../design/tokens'
import { autoResumeDay, joinTime, nextOccurrence, splitTime, typeDigit } from '../../lib/autoResume'
import { prefersReducedMotion } from '../../lib/chatFlight'
import { useDismiss } from '../../lib/hooks'
import { useT } from '../../lib/i18n'
import { Button, PopoverSurface, SegmentedControl } from '../ui'

// 시각 고르기 — 단추를 누르면 오전/오후 단추와 시·분 휠이 뜬다. 값은 "HH:MM"(24시간)이고 고르는 즉시 바뀐다.
//   휠은 브라우저 스크롤 그대로다(손가락 관성, 트랙패드). 줄 누르기, 위아래 화살표, 숫자 입력으로도 고른다.

const ROW = 40
const VISIBLE = 5
const HOURS = [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
const MINUTES = Array.from({ length: 60 }, (_, i) => i)
const pad = (n: number) => String(n).padStart(2, '0')

/** 끝없이 도는 휠. 같은 목록을 여러 벌 이어 두고, 멈추면 가운데 벌의 같은 줄로 옮긴다. */
function Wheel({ label, items, copies, value, format, onChange }: {
  label: string
  items: readonly number[]
  /** 이어 붙일 벌 수(홀수). */
  copies: number
  value: number
  format: (n: number) => string
  onChange: (n: number) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const shown = useRef<number | null>(null)
  const settle = useRef<number | undefined>(undefined)
  const typed = useRef({ text: '', at: 0 })
  const size = items.length
  const home = size * ((copies - 1) / 2)

  // 밖에서 바뀐 값만 따라간다. 스스로 굴러 바뀐 값까지 따라가면 굴러가던 휠이 멈춘다.
  useLayoutEffect(() => {
    if (shown.current === value) return
    shown.current = value
    ref.current!.scrollTop = (home + items.indexOf(value) - (VISIBLE - 1) / 2) * ROW
  }, [value, items, home])
  useEffect(() => () => window.clearTimeout(settle.current), [])

  const centerRow = () => Math.round(ref.current!.scrollTop / ROW) + (VISIBLE - 1) / 2

  const onScroll = () => {
    const row = centerRow()
    const next = items[row % size]
    if (next !== shown.current) {
      shown.current = next
      onChange(next)
    }
    window.clearTimeout(settle.current)
    settle.current = window.setTimeout(() => {
      const off = home + (row % size) - row
      if (off && ref.current) ref.current.scrollTop += off * ROW
    }, 160)
  }

  const onClick = (e: MouseEvent) => {
    const row = (e.target as HTMLElement).dataset.row
    if (row === undefined) return
    ref.current!.scrollTo({ top: (Number(row) - (VISIBLE - 1) / 2) * ROW, behavior: prefersReducedMotion() ? 'auto' : 'smooth' })
  }

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return
    const at = items.indexOf(value)
    let next: number | null = null
    if (e.key === 'ArrowUp') next = items[(at + 1) % size]
    else if (e.key === 'ArrowDown') next = items[(at - 1 + size) % size]
    else if (e.key === 'Home') next = Math.min(...items)
    else if (e.key === 'End') next = Math.max(...items)
    else if (/^\d$/.test(e.key)) {
      const fresh = e.timeStamp - typed.current.at > 1200
      typed.current = { text: typeDigit(fresh ? '' : typed.current.text, e.key, Math.max(...items)), at: e.timeStamp }
      const n = Number(typed.current.text)
      if (items.includes(n)) next = n
    } else return
    e.preventDefault()
    if (next !== null && next !== value) onChange(next)
  }

  return (
    <div
      ref={ref}
      role="spinbutton"
      tabIndex={0}
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={Math.min(...items)}
      aria-valuemax={Math.max(...items)}
      aria-valuetext={format(value)}
      className="time-wheel no-scrollbar"
      style={{ height: ROW * VISIBLE }}
      onScroll={onScroll}
      onClick={onClick}
      onKeyDown={onKeyDown}
    >
      {Array.from({ length: size * copies }, (_, row) => (
        <div key={row} aria-hidden data-row={row} data-on={items[row % size] === value || undefined} className="time-wheel-row" style={{ height: ROW }}>
          {format(items[row % size])}
        </div>
      ))}
    </div>
  )
}

export function TimeField({ value, onChange, disabled, fixedAt }: {
  /** "HH:MM" (24시간) */
  value: string
  onChange: (next: string) => void
  disabled?: boolean
  /** 이미 잡힌 예약의 실제 시각(ms). 아직 시각을 바꾸지 않았을 때 날짜를 맞게 보이려고 쓴다. */
  fixedAt?: number
}) {
  const t = useT()
  const uid = useId()
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  // 시와 분 휠이 함께 굴러갈 때 서로의 최신 값을 덮지 않게 마지막 값을 따로 든다.
  const latest = useRef(value)
  useLayoutEffect(() => { latest.current = value }, [value])
  useDismiss(wrapRef, () => setOpen(false), open)
  useEffect(() => {
    if (open) wrapRef.current?.querySelector<HTMLElement>('[role="spinbutton"]')?.focus({ preventScroll: true })
  }, [open])

  const { pm, hour, minute } = splitTime(value)
  const patch = (part: Partial<ReturnType<typeof splitTime>>) => {
    latest.current = joinTime({ ...splitTime(latest.current), ...part })
    onChange(latest.current)
  }
  const close = () => {
    setOpen(false)
    triggerRef.current?.focus({ preventScroll: true })
  }
  const text = t('composer.time.value', { half: t(pm ? 'composer.time.pm' : 'composer.time.am'), time: `${hour}:${pad(minute)}` })
  const day = autoResumeDay(fixedAt ?? nextOccurrence(value) ?? 0)
  const dayText = day === 'today' ? t('composer.time.today') : day === 'tomorrow' ? t('composer.time.tomorrow') : day

  return (
    <div
      ref={wrapRef}
      className="flex flex-col"
      style={{ position: 'relative', gap: 3, fontSize: 12, color: C.label2 }}
      onKeyDown={(e) => {
        if (!open) return
        const wheel = (e.target as HTMLElement).getAttribute('role') === 'spinbutton'
        if (e.key !== 'Escape' && !(e.key === 'Enter' && wheel)) return
        // 바깥 막대까지 Esc를 받으면 예약 막대가 통째로 닫힌다.
        e.preventDefault()
        e.stopPropagation()
        close()
      }}
      onBlur={(e) => {
        if (e.relatedTarget && !wrapRef.current?.contains(e.relatedTarget)) setOpen(false)
      }}
    >
      <span id={`${uid}-label`}>{t('composer.autoResume.timeLabel')}</span>
      <button
        ref={triggerRef}
        id={`${uid}-value`}
        type="button"
        autoFocus
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-labelledby={`${uid}-label ${uid}-value`}
        className="sheet-field hit-44 flex items-center justify-between"
        onClick={() => setOpen((o) => !o)}
        style={{
          height: 36,
          minWidth: 116,
          gap: 8,
          padding: '0 10px',
          border: `1px solid ${C.sep}`,
          borderRadius: R.field,
          background: C.fill,
          color: C.label,
          fontSize: 14,
          fontVariantNumeric: 'tabular-nums',
          whiteSpace: 'nowrap',
          cursor: 'pointer',
        }}
      >
        {text}
        <ChevronDown size={14} className="chev-flip" data-open={open ? '1' : undefined} style={{ color: C.label3 }} aria-hidden />
      </button>
      {open && (
        <PopoverSurface direction="up" align="left" role="dialog" aria-label={t('composer.time.pick')} style={{ width: 248, padding: 12 }}>
          <SegmentedControl
            size="compact"
            fullWidth
            itemHeight={34}
            fontSize={13}
            value={pm ? 'pm' : 'am'}
            onChange={(v) => patch({ pm: v === 'pm' })}
            items={[{ value: 'am', label: t('composer.time.am') }, { value: 'pm', label: t('composer.time.pm') }]}
          />
          <div className="time-wheels" style={{ margin: '8px 0' }}>
            <span aria-hidden className="time-wheels-band" style={{ height: ROW, borderRadius: R.field }} />
            <Wheel label={t('composer.time.hour')} items={HOURS} copies={15} value={hour} format={String} onChange={(h) => patch({ hour: h })} />
            <span aria-hidden className="time-wheels-colon">:</span>
            <Wheel label={t('composer.time.minute')} items={MINUTES} copies={5} value={minute} format={pad} onChange={(m) => patch({ minute: m })} />
          </div>
          <div className="flex items-center justify-between" style={{ gap: 8 }}>
            <span style={{ paddingLeft: 4, fontSize: 13, color: C.label2, fontVariantNumeric: 'tabular-nums' }}>{dayText} {text}</span>
            <Button type="button" tone="primary" height={36} paddingX={14} fontSize={13} className="hit-44" onClick={close}>
              {t('composer.time.done')}
            </Button>
          </div>
        </PopoverSurface>
      )}
    </div>
  )
}
