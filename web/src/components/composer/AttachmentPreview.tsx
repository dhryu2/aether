import { useState, type CSSProperties } from 'react'
import { X, FileText, TextCursorInput } from 'lucide-react'
import { C, R, alpha } from '../../design/tokens'
import { useT } from '../../lib/i18n'
import { IconButton } from '../ui'
import type { Attachment } from '../../lib/attachments'
import { MenuItem } from '../WorkMenu'
import { copyItem, menuOf, onContextMenuFor } from '../contextMenuFor'
import { TextFileIcon, TextMeta } from '../stream/Attachments'
import { TextAttachmentViewer } from '../stream/TextAttachmentViewer'

// 첨부 미리보기 제거(×) 버튼 스타일 — 이미지/파일 칩 두 분기 공용.
const REMOVE_BTN_STYLE: CSSProperties = { position: 'absolute', top: -6, right: -6, background: C.label, boxShadow: `0 1px 4px ${alpha.ink(0.4)}` }

// 첨부 미리보기 — 이미지는 썸네일, PDF·텍스트/코드는 파일 칩. 개별 제거(×). 전송/전환 시 비워짐.
export function AttachmentPreview({ items, note, onRemove, onExpand }: {
  items: Attachment[]
  /** 형식·크기·개수 초과 안내(빈 문자열이면 표시 안 함). */
  note: string
  onRemove: (i: number) => void
  /** 붙여넣은 글자 파일을 입력칸 글로 되돌린다. */
  onExpand: (i: number) => void
}) {
  const t = useT()
  const [viewing, setViewing] = useState<Attachment | null>(null)
  return (
    <div className="flex flex-col" style={{ gap: 6, marginBottom: 8 }}>
      {items.length > 0 && (
        <div className="flex flex-wrap" style={{ gap: 8 }}>
          {items.map((a, i) => {
            const remove = (
              <IconButton label={t('composer.attach.remove')} onClick={() => onRemove(i)} size={20} radius={10} color={C.onTint} style={REMOVE_BTN_STYLE}>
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
                <img src={a.url} alt={t('composer.attach.previewAlt')} style={{ width: 60, height: 60, objectFit: 'cover', borderRadius: R.pill, border: `1px solid ${C.sep}` }} />
                {remove}
              </div>
            ) : a.kind === 'text' ? (
              <div key={i} className="inline-flex items-center" style={{ position: 'relative', gap: 4, maxWidth: 260, padding: '3px 10px 3px 4px', borderRadius: R.pill, background: C.bg2, border: `1px solid ${C.sep}` }} onContextMenu={menu}>
                <button type="button" className="press inline-flex items-center" onClick={() => setViewing(a)} title={a.name} style={{ gap: 7, minWidth: 0, padding: '4px 4px 4px 6px', border: 'none', background: 'transparent', cursor: 'pointer', color: C.label2, textAlign: 'left' }}>
                  <TextFileIcon name={a.name} size={15} />
                  <span className="truncate" style={{ fontSize: 12, fontWeight: 600 }}>{a.name}</span>
                  <TextMeta name={a.name} data={a.data} />
                </button>
                {a.pasted && (
                  <IconButton label={t('composer.attach.expand')} onClick={() => onExpand(i)} size={24} radius={12} color={C.label2}>
                    <TextCursorInput size={14} />
                  </IconButton>
                )}
                {remove}
              </div>
            ) : (
              <div key={i} className="inline-flex items-center" style={{ position: 'relative', gap: 7, maxWidth: 200, padding: '7px 10px', borderRadius: R.pill, background: C.bg2, border: `1px solid ${C.sep}` }} onContextMenu={menu}>
                <FileText size={15} style={{ color: C.del, flexShrink: 0 }} />
                <span className="truncate" style={{ fontSize: 12, fontWeight: 600, color: C.label2 }} title={a.name}>{a.name}</span>
                <span style={{ fontSize: 10, color: C.label3, flexShrink: 0 }}>PDF</span>
                {remove}
              </div>
            )
          })}
        </div>
      )}
      {note && <span style={{ fontSize: 11.5, color: C.del }}>{note}</span>}
      {viewing && <TextAttachmentViewer name={viewing.name} data={viewing.data} onClose={() => setViewing(null)} />}
    </div>
  )
}
