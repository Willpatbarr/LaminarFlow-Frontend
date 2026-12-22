import { createEffect, createSignal, Show } from 'solid-js'

import { Toast } from '@/components/ui/Toast'
import { archiveDocument, sync, unarchiveDocument, type Doc } from '@/sync'

// The last document archived here, as it was, so Undo can bring it back: the
// ticket's ArchiveUndoToast, for a document (LFW-69). Module level because the
// archive is often made on the document's own page, which is left a moment later.
const [archivedDocument, setArchivedDocument] = createSignal<Doc | null>(null)

/** Archives through the outbox and offers to undo it. */
export async function archiveDocumentWithUndo(id: string) {
    const archived = await archiveDocument(id)
    if (archived) setArchivedDocument(archived)
}

/** For tests, and for sign-out. */
export function clearArchivedDocument() {
    setArchivedDocument(null)
}

export function ArchivedDocumentToast() {
    // Another account's document must never be offered after signing out.
    createEffect(
        () => sync.active,
        (active) => {
            if (!active) clearArchivedDocument()
        },
    )

    async function undo() {
        const document = archivedDocument()
        if (!document) return
        setArchivedDocument(null)
        await unarchiveDocument(document)
    }

    return (
        <Show when={archivedDocument()}>
            {(document) => (
                <Toast
                    hue="blue"
                    title={`Archived “${document().title.trim() || 'Untitled'}”`}
                    detail="It has left the list for everyone."
                    action="Undo"
                    onAction={() => void undo()}
                    onDismiss={clearArchivedDocument}
                />
            )}
        </Show>
    )
}
