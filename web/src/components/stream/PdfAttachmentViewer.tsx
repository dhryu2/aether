// 첨부 PDF 상세 팝업. 보낸 메시지의 칩과 입력칸 대기 칩이 같이 쓴다.
//   본문(data)이 손에 있을 때만 열기·다운로드를 준다. 서버에 저장된 PDF는 서버가 내주지 않는다.
import { useCallback } from 'react'
import { createPortal } from 'react-dom'
import { Download, ExternalLink, FileText } from 'lucide-react'
import { C, Z } from '../../design/tokens'
import { useT } from '../../lib/i18n'
import { formatBytes } from '../../lib/attachments'
import { base64ByteLength } from '../../lib/attachmentViewer'
import { Button, ModalCard, ModalHeader, ModalShell } from '../ui'

export function PdfAttachmentViewer({ name, data, stub, size, onClose, onRemove }: {
  name: string
  /** base64 본문. 저장본(ref)과 stub에는 없다. */
  data?: string
  /** 비영속 자리표시 기록. */
  stub?: boolean
  size?: number
  onClose: () => void
  /** 입력칸 대기 첨부에서만 준다. */
  onRemove?: () => void
}) {
  const t = useT()
  // 링크가 문서에 붙을 때 Blob 주소를 만들어 끼우고, 떨어질 때 치운다.
  const bindLinks = useCallback((box: HTMLDivElement | null) => {
    if (!box || !data) return
    const url = URL.createObjectURL(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: 'application/pdf' }))
    box.querySelectorAll('a').forEach((a) => { a.href = url })
    return () => URL.revokeObjectURL(url)
  }, [data])

  const bytes = size ?? (data ? base64ByteLength(data) : 0)
  const note = stub ? t('stream.attachment.docEphemeral') : data ? null : t('stream.attachment.docStored')

  return createPortal(
    <ModalShell onClose={onClose} zIndex={Z.root.fileViewer}>
      <ModalCard variant="sheet" maxWidth={440} data-window="pdf-attachment-viewer">
        <ModalHeader title={name} onClose={onClose} closeLabel={t('common.close')} />
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, textAlign: 'center', minWidth: 0 }}>
          <FileText size={36} style={{ color: C.del }} />
          <div style={{ fontSize: 14, fontWeight: 600, overflowWrap: 'anywhere', maxWidth: '100%' }}>{name}</div>
          <div style={{ fontSize: 12, color: C.label2 }}>{bytes ? `PDF · ${formatBytes(bytes)}` : 'PDF'}</div>
          {note && <p style={{ margin: 0, fontSize: 13, color: C.label2 }}>{note}</p>}
          {data && (
            <div ref={bindLinks} className="flex flex-wrap" style={{ gap: 8, justifyContent: 'center' }}>
              <a className="press sheet-link" href="#" target="_blank" rel="noopener noreferrer">
                <ExternalLink size={15} /> {t('stream.attachment.openTab')}
              </a>
              <a className="press sheet-link" href="#" download={name}>
                <Download size={15} /> {t('stream.attachment.download')}
              </a>
            </div>
          )}
          {onRemove && <Button tone="danger" onClick={onRemove}>{t('composer.attach.remove')}</Button>}
        </div>
      </ModalCard>
    </ModalShell>,
    document.body,
  )
}
