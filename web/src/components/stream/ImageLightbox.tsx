// 이미지 전체 화면 보기. 보낸 메시지의 이미지와 입력칸 대기 이미지가 같이 쓴다.
//   창이 말풍선 안의 transform에 갇히지 않게 문서 맨 위에 그린다.
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronLeft, ChevronRight, Download, Minus, Plus, Trash2, X } from 'lucide-react'
import { Z } from '../../design/tokens'
import { useT } from '../../lib/i18n'
import { useBodyScrollLock, useEscape } from '../../lib/hooks'
import { useFocusTrap } from '../../lib/focusTrap'
import * as modalStack from '../../lib/modalStack'
import { formatBytes } from '../../lib/attachments'
import { MAX_ZOOM, clampPanOffset, clampZoom, indexAfterRemove, nextZoomScale, stepGalleryIndex } from '../../lib/attachmentViewer'

export type LightboxItem = {
  url: string
  /** 없으면 '첨부 이미지'. */
  name?: string
  format?: string
  /** 바이트. 모르면 생략한다. */
  size?: number
}

type View = { index: number; url: string; scale: number; x: number; y: number; natural: { width: number; height: number } | null }

const TOGGLE_ZOOM = 2.5
const TAP_SLOP = 8
const SWIPE_MIN = 50
const DOUBLE_TAP_MS = 300

export function ImageLightbox({ items, index, onIndexChange, onClose, onRemove }: {
  items: LightboxItem[]
  index: number
  onIndexChange: (i: number) => void
  onClose: () => void
  /** 있으면 '첨부 제거' 버튼이 보인다. next는 지운 뒤 보여 줄 자리(남는 것이 없으면 null). */
  onRemove?: (i: number, next: number | null) => void
}) {
  const t = useT()
  const titleId = useId()
  const rootRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const imgRef = useRef<HTMLImageElement>(null)
  const item = items[index]
  const total = items.length

  useEscape(true, onClose)
  useBodyScrollLock(true)
  useFocusTrap(rootRef, () => closeRef.current)
  useLayoutEffect(() => {
    modalStack.push(titleId)
    return () => modalStack.remove(titleId)
  }, [titleId])

  // 이미지가 바뀌면 배율·위치를 처음으로 되돌린다.
  const fresh: View = { index, url: item.url, scale: 1, x: 0, y: 0, natural: null }
  const [stored, setView] = useState<View>(fresh)
  const view = stored.index === index && stored.url === item.url ? stored : fresh
  const viewRef = useRef(view)
  useLayoutEffect(() => { viewRef.current = view })

  const apply = (scale: number, x: number, y: number) => {
    const img = imgRef.current
    const stage = stageRef.current
    if (!img || !stage) return
    const s = clampZoom(scale)
    const offset = clampPanOffset({ x, y }, s, { width: img.offsetWidth, height: img.offsetHeight }, { width: stage.clientWidth, height: stage.clientHeight })
    const next = { ...viewRef.current, scale: s, ...offset }
    // 다시 그리기 전에 들어오는 다음 포인터·휠 사건이 이 값을 이어받는다.
    viewRef.current = next
    setView(next)
  }
  const zoomTo = (scale: number) => {
    const v = viewRef.current
    const ratio = clampZoom(scale) / v.scale
    apply(scale, v.x * ratio, v.y * ratio)
  }
  const step = (delta: -1 | 1) => onIndexChange(stepGalleryIndex(index, delta, total))

  const actions = useRef({ step, zoomTo })
  useLayoutEffect(() => { actions.current = { step, zoomTo } })

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return
      if (e.key === 'ArrowLeft') actions.current.step(-1)
      else if (e.key === 'ArrowRight') actions.current.step(1)
      else return
      e.preventDefault()
    }
    // React의 onWheel은 passive라 트랙패드 핀치(ctrl+휠)가 페이지 전체를 확대하는 것을 못 막는다.
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      actions.current.zoomTo(viewRef.current.scale * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002)))
    }
    const stage = stageRef.current
    window.addEventListener('keydown', onKey)
    stage?.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      window.removeEventListener('keydown', onKey)
      stage?.removeEventListener('wheel', onWheel)
    }
  }, [])

  // ── 손가락·마우스: 1개면 이동(확대 중) 또는 스와이프, 2개면 핀치 ──
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  const gesture = useRef({ startX: 0, startY: 0, x: 0, y: 0, pinchDistance: 0, pinchScale: 1, moved: false, pinched: false, onImage: false })
  const lastTap = useRef(0)

  const distance = () => {
    const [a, b] = [...pointers.current.values()]
    return Math.hypot(a.x - b.x, a.y - b.y)
  }
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    const g = gesture.current
    if (pointers.current.size === 1) {
      Object.assign(g, { startX: e.clientX, startY: e.clientY, x: view.x, y: view.y, moved: false, pinched: false, onImage: e.target === imgRef.current })
    } else if (pointers.current.size === 2) {
      Object.assign(g, { pinchDistance: distance(), pinchScale: view.scale, moved: true, pinched: true })
    }
  }
  const onPointerMove = (e: React.PointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    const g = gesture.current
    if (pointers.current.size === 2) {
      if (g.pinchDistance > 0) zoomTo(g.pinchScale * (distance() / g.pinchDistance))
      return
    }
    const dx = e.clientX - g.startX
    const dy = e.clientY - g.startY
    if (Math.hypot(dx, dy) > TAP_SLOP) g.moved = true
    if (g.moved && !g.pinched && viewRef.current.scale > 1) apply(viewRef.current.scale, g.x + dx, g.y + dy)
  }
  const onPointerUp = (e: React.PointerEvent) => {
    if (!pointers.current.delete(e.pointerId) || pointers.current.size > 0) return
    const g = gesture.current
    const dx = e.clientX - g.startX
    const dy = e.clientY - g.startY
    if (!g.moved) {
      if (!g.onImage) return
      if (e.timeStamp - lastTap.current < DOUBLE_TAP_MS) {
        lastTap.current = 0
        zoomTo(viewRef.current.scale > 1 ? 1 : TOGGLE_ZOOM)
      } else lastTap.current = e.timeStamp
      return
    }
    if (!g.pinched && e.pointerType !== 'mouse' && viewRef.current.scale === 1 && Math.abs(dx) > SWIPE_MIN && Math.abs(dx) > Math.abs(dy)) {
      step(dx < 0 ? 1 : -1)
    }
  }
  const onPointerCancel = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId)
    gesture.current.moved = true
  }
  // 닫기는 click에서 한다. pointerup에서 닫으면 터치의 뒤따르는 click이 밑 화면에 떨어진다.
  const onClick = () => {
    const g = gesture.current
    if (!g.moved && !g.onImage && viewRef.current.scale === 1) onClose()
  }

  const title = item.name || t('stream.attachment.imageAlt')
  const meta = [
    item.format,
    view.natural && `${view.natural.width} × ${view.natural.height}`,
    item.size ? formatBytes(item.size) : null,
  ].filter(Boolean).join(' · ')

  return createPortal(
    <div ref={rootRef} className="lightbox fade-in" role="dialog" aria-modal="true" aria-labelledby={titleId} style={{ zIndex: Z.root.fileViewer }}>
      <div className="lightbox-bar lightbox-top">
        <h2 id={titleId} className="lightbox-title truncate">{title}</h2>
        {total > 1 && <span className="lightbox-count" aria-live="polite">{index + 1} / {total}</span>}
        <button ref={closeRef} type="button" className="press lightbox-btn" aria-label={t('common.close')} onClick={onClose}>
          <X size={20} />
        </button>
      </div>
      <div className="lightbox-body">
        <div
          ref={stageRef}
          className="lightbox-stage"
          data-zoomed={view.scale > 1 ? '' : undefined}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
          onClick={onClick}
        >
          <img
            key={`${index}:${total}`}
            ref={imgRef}
            src={item.url}
            alt={title}
            draggable={false}
            onLoad={(e) => {
              const { naturalWidth: width, naturalHeight: height } = e.currentTarget
              const next = { ...viewRef.current, natural: { width, height } }
              viewRef.current = next
              setView(next)
            }}
            style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}
          />
        </div>
        {total > 1 && (
          <>
            <button type="button" className="press lightbox-btn lightbox-nav lightbox-prev" aria-label={t('stream.attachment.prev')} disabled={index === 0} onClick={() => step(-1)}>
              <ChevronLeft size={24} />
            </button>
            <button type="button" className="press lightbox-btn lightbox-nav lightbox-next" aria-label={t('stream.attachment.next')} disabled={index === total - 1} onClick={() => step(1)}>
              <ChevronRight size={24} />
            </button>
          </>
        )}
      </div>
      <div className="lightbox-bar lightbox-bottom">
        <span className="lightbox-meta">{meta}</span>
        <div className="lightbox-actions">
          <button type="button" className="press lightbox-btn" aria-label={t('stream.attachment.zoomOut')} disabled={view.scale <= 1} onClick={() => zoomTo(nextZoomScale(view.scale, 'out'))}>
            <Minus size={18} />
          </button>
          <button type="button" className="press lightbox-btn lightbox-zoom" aria-label={t('stream.attachment.zoomReset', { n: Math.round(view.scale * 100) })} onClick={() => zoomTo(1)}>
            {Math.round(view.scale * 100)}%
          </button>
          <button type="button" className="press lightbox-btn" aria-label={t('stream.attachment.zoomIn')} disabled={view.scale >= MAX_ZOOM} onClick={() => zoomTo(nextZoomScale(view.scale, 'in'))}>
            <Plus size={18} />
          </button>
          <a className="press lightbox-btn" href={item.url} download={item.name || true} aria-label={t('stream.attachment.download')} title={t('stream.attachment.download')}>
            <Download size={18} />
          </a>
          {onRemove && (
            <button type="button" className="press lightbox-btn lightbox-remove" onClick={() => onRemove(index, indexAfterRemove(index, index, total))}>
              <Trash2 size={16} /> {t('composer.attach.remove')}
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  )
}
