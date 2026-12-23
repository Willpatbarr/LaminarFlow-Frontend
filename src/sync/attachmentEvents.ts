/*
┌─ sync ──────────────────────────────────────────
│  attachment events off the change feed (LFW-102)
├─ out ───────────────────────────────────────────
│      AttachmentEvent                        { created, attachmentId, ticketId?, documentId? }
│      onAttachmentEvent(fn) → off            hear every upload and delete anywhere
│      publishAttachmentFrame(frame)          for the socket: reads a frame, tells the listeners
*/
// Files are not synced rows, so `attachment.created` / `attachment.deleted` do
// not go through the engine. The attachments list listens here and asks the
// server for its list again, which is always right, rather than patching what it
// holds. A server older than these events sends neither; the list then only
// catches up when it reloads for its other reasons, as before.

export type AttachmentEvent = { created: boolean; attachmentId: string; ticketId?: string; documentId?: string }

const listeners = new Set<(event: AttachmentEvent) => void>()

export function onAttachmentEvent(fn: (event: AttachmentEvent) => void): () => void {
    listeners.add(fn)
    return () => {
        listeners.delete(fn)
    }
}

/** Reads one change-feed frame; does nothing for any other kind. Never throws. */
export function publishAttachmentFrame(frame: unknown): void {
    if (typeof frame !== 'object' || frame === null) return
    const { type, attachment_id: attachmentId, ticket_id: ticketId, document_id: documentId } = frame as Record<string, unknown>
    if (type !== 'attachment.created' && type !== 'attachment.deleted') return
    if (typeof attachmentId !== 'string') return
    const event: AttachmentEvent = { created: type === 'attachment.created', attachmentId }
    if (typeof ticketId === 'string') event.ticketId = ticketId
    if (typeof documentId === 'string') event.documentId = documentId
    for (const fn of [...listeners]) {
        try {
            fn(event)
        } catch (error) {
            console.error('an attachment listener failed', error)
        }
    }
}
