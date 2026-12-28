import { useState, type CSSProperties } from 'react'
import { X, FileText, TextCursorInput } from 'lucide-react'
import { C, R, alpha } from '../../design/tokens'
import { useT } from '../../lib/i18n'
import { IconButton, Spinner } from '../ui'
import type { Attachment, PendingAttach } from '../../lib/attachments'
import { MenuItem } from '../WorkMenu'
import { copyItem, menuOf, onContextMenuFor } from '../contextMenuFor'
import { TextFileIcon, TextMeta } from '../stream/Attachments'
import { TextAttachmentViewer } from '../stream/TextAttachmentViewer'
import { ImageLightbox } from '../stream/ImageLightbox'
import { PdfAttachmentViewer } from '../stream/PdfAttachmentViewer'
import { base64ByteLength, imageFormatLabel } from '../../lib/attachmentViewer'

// 첨부 미리보기 제거(×) 버튼 스타일 — 이미지/파일 칩 두 분기 공용.
// 누름 범위를 28로 좁힌다. 44면 칩 안의 펼치기 버튼을 덮어 잘못 지워진다.
const REMOVE_BTN_STYLE = { position: 'absolute', top: -6, right: -6, background: C.cellHi, border: `1px solid ${C.sep}`, boxShadow: `0 1px 4px ${alpha.ink(0.4)}`, '--hit-w': '28px', '--hit-h': '28px' } as CSSProperties

// 첨부 미리보기 — 이미지는 썸네일(누르면 크게 보기), PDF·텍스트/코드는 파일 칩. 개별 제거(×). 전송/전환 시 비워짐.
export function AttachmentPreview({ items, pending, onRemove, onCancelPending, onExpand }: {
  items: Attachment[]
  /** 읽거나 변환하는 중인 파일. 끝난 첨부 뒤, 결과가 들어올 자리에 그린다. */
  pending: PendingAttach[]
  onRemove: (i: number) => void
  onCancelPending: (id: number) => void
  /** 붙여넣은 글자 파일을 입력칸 글로 되돌린다. */
  onExpand: (i: number) => void
}) {
  const t = useT()
  const [viewing, setViewing] = useState<Attachment | null>(null)
  // 자리 번호가 아니라 첨부 객체를 기억한다. 목록이 밖에서 바뀌어도 엉뚱한 첨부가 열리지 않는다.
  const [zoomed, setZoomed] = useState<Attachment | null>(null)
  const [pdf, setPdf] = useState<Attachment | null>(null)
  const images = items.filter((a) => a.kind === 'image' && a.url)
  const zoomedIndex = zoomed ? images.indexOf(zoomed) : -1
  return (
    <div className="flex flex-col" style={{ gap: 6, marginBottom: 8 }}>
      {(items.length > 0 || pending.length > 0) && (
        <div className="flex flex-wrap" style={{ gap: 8 }}>
          {items.map((a, i) => {
            const remove = (
              <IconButton label={t('composer.attach.remove')} onClick={() => onRemove(i)} size={20} radius={10} color={C.label} className="hit-44" style={REMOVE_BTN_STYLE}>
                <X size={12} />
              </IconButton>
            )
            // 이미지 위는 브라우저 기본 메뉴(이미지 저장)가 뜨므로 이 메뉴는 문서 칩에서 쓰인다.
            const menu = onContextMenuFor(() => menuOf(
              copyItem(a.name, t('menu.copyFileName')),
              <MenuItem onClick={() => onRemove(i)}>{t('composer.attach.remove')}</MenuItem>,
            ))
            return a.kind === 'image' && a.url ? (
              <div key={i} style={{ position: 'relative', width: 60, height: 60, flexShrink: 0 }} onContextMenu={menu}>
                <button type="button" className="press attach-thumb" onClick={() => setZoomed(a)} title={a.name} aria-label={`${t('stream.attachment.zoomImage')}: ${a.name}`} style={{ borderRadius: R.pill }}>
                  <img src={a.url} alt={t('composer.attach.previewAlt')} style={{ width: 60, height: 60, objectFit: 'cover', borderRadius: R.pill, outline: '1px solid var(--img-edge)', outlineOffset: -1, display: 'block' }} />
                </button>
                {remove}
              </div>
            ) : a.kind === 'text' ? (
              <div key={i} className="inline-flex items-center" style={{ position: 'relative', gap: 4, maxWidth: 260, padding: '3px 20px 3px 4px', borderRadius: R.pill, background: C.bg2, border: `1px solid ${C.sep}` }} onContextMenu={menu}>
                <button type="button" className="press inline-flex items-center" onClick={() => setViewing(a)} title={a.name} style={{ gap: 7, minWidth: 0, padding: '4px 4px 4px 6px', border: 'none', background: 'transparent', cursor: 'pointer', color: C.label2, textAlign: 'left' }}>
                  <TextFileIcon name={a.name} size={15} />
                  <span className="truncate" style={{ fontSize: 12, fontWeight: 600 }}>{a.name}</span>
                  <TextMeta name={a.name} data={a.data} />
                </button>
                {a.pasted && (
                  <IconButton label={t('composer.attach.expand')} onClick={() => onExpand(i)} size={24} radius={12} color={C.label2} className="hit-44">
                    <TextCursorInput size={14} />
                  </IconButton>
                )}
                {remove}
              </div>
            ) : (
              <div key={i} className="inline-flex items-center" style={{ position: 'relative', gap: 7, maxWidth: 200, padding: '7px 20px 7px 10px', borderRadius: R.pill, background: C.bg2, border: `1px solid ${C.sep}` }} onContextMenu={menu}>
                <button type="button" className="press inline-flex items-center" onClick={() => setPdf(a)} title={a.name} style={{ gap: 7, minWidth: 0, padding: 0, border: 'none', background: 'transparent', cursor: 'pointer', textAlign: 'left' }}>
                  <FileText size={15} style={{ color: C.del, flexShrink: 0 }} />
                  <span className="truncate" style={{ fontSize: 12, fontWeight: 600, color: C.label2 }}>{a.name}</span>
                  <span style={{ fontSize: 11, color: C.label3, flexShrink: 0 }}>PDF</span>
                </button>
                {remove}
              </div>
            )
          })}
          {pending.map((p) => {
            const label = t(p.heic ? 'composer.attach.converting' : 'composer.attach.reading')
            const cancel = (
              <IconButton label={t('composer.attach.cancel')} onClick={() => onCancelPending(p.id)} size={20} radius={10} color={C.label} className="hit-44" style={REMOVE_BTN_STYLE}>
                <X size={12} />
              </IconButton>
            )
            // 이미지는 썸네일과 같은 크기로 자리를 잡아 결과가 들어와도 줄이 흔들리지 않는다.
            return p.image ? (
              <div key={`p${p.id}`} role="status" aria-label={`${p.name}, ${label}`} title={p.name} className="flex flex-col items-center justify-center" style={{ position: 'relative', width: 60, height: 60, flexShrink: 0, gap: 5, borderRadius: R.pill, background: C.bg2, border: `1px solid ${C.sep}` }}>
                <Spinner size={18} thickness={2} />
                <span aria-hidden style={{ fontSize: 11, lineHeight: 1, color: C.label2 }}>{label}</span>
                {cancel}
              </div>
            ) : (
              <div key={`p${p.id}`} role="status" aria-label={`${p.name}, ${label}`} className="inline-flex items-center" style={{ position: 'relative', gap: 7, maxWidth: 200, padding: '7px 20px 7px 10px', borderRadius: R.pill, background: C.bg2, border: `1px solid ${C.sep}` }}>
                <Spinner size={14} thickness={2} />
                <span aria-hidden className="truncate" style={{ fontSize: 12, fontWeight: 600, color: C.label2 }} title={p.name}>{p.name}</span>
                <span aria-hidden style={{ fontSize: 11, color: C.label3, flexShrink: 0 }}>{label}</span>
                {cancel}
              </div>
            )
          })}
        </div>
      )}
      {viewing && <TextAttachmentViewer name={viewing.name} data={viewing.data} onClose={() => setViewing(null)} />}
      {zoomedIndex >= 0 && (
        <ImageLightbox
          items={images.map((a) => ({ url: a.url!, name: a.name, format: imageFormatLabel(a.media_type), size: base64ByteLength(a.data) }))}
          index={zoomedIndex}
          onIndexChange={(i) => setZoomed(images[i])}
          onClose={() => setZoomed(null)}
          onRemove={(i, next) => {
            setZoomed(next === null ? null : images.filter((_, j) => j !== i)[next])
            onRemove(items.indexOf(images[i]))
          }}
        />
      )}
      {pdf && items.includes(pdf) && (
        <PdfAttachmentViewer name={pdf.name} data={pdf.data} onClose={() => setPdf(null)} onRemove={() => { setPdf(null); onRemove(items.indexOf(pdf)) }} />
      )}
    </div>
  )
}
