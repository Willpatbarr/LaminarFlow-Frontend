import { createEffect, createSignal, Show } from 'solid-js'

import { Toast } from '@/components/ui/Toast'
import { can } from '@/features/auth'
import { CONTENT_KEY } from '../content'
import { documentArchiveOnHold, documentById, documentHead, resolveId, sync, updateDocument } from '@/sync'

// "Made this an Aspect." as a toast, not a line above the title (LAM-216). Module
// level because the page that says it and the shell's toast area are in different
// parts of the tree. No timer, as with every toast here: it stays until dismissed.
//
// The page changes shape, so the toast says where the text went and offers Undo
// (LKIT-56): the document becomes a normal one again. No text is dropped: the text
// is every field that holds any, in field order, the first as it is and each other
// under a "## <Label>" heading, words still being typed in a field included. Undo
// is offered only while the document can be edited, as the forward action is.
const [shown, setShown] = createSignal(0)

/** The document that became an Aspect, the field its text went into, and the type's
 *  fields in order. */
export type MadeAspect = { documentId: string; fieldId: string; fieldLabel: string; fields: { id: string; label: string }[] }

const [made, setMade] = createSignal<MadeAspect | null>(null)

/** Says that the document just became an Aspect. */
export function notifyMadeAspect(what?: MadeAspect) {
    setShown((n) => n + 1)
    setMade(what ?? null)
}

/** For tests, and for sign-out. */
export function clearMadeAspect() {
    setShown(0)
    setMade(null)
}

// The open field editors' saves, so Undo reads what was typed and not only what
// was saved before it.
const fieldSaves = new Set<{ documentId: () => string; flush: () => Promise<unknown> }>()

/** An aspect field editor's save, for Undo to run first. Returns the unregister. */
export function registerFieldSave(documentId: () => string, flush: () => Promise<unknown>): () => void {
    const entry = { documentId, flush }
    fieldSaves.add(entry)
    return () => {
        fieldSaves.delete(entry)
    }
}

/** A normal document's text made from an aspect's fields: every field that holds
 *  text, in field order, the first as it is and the others under "## <Label>". Text
 *  under a key the type no longer names follows, as it is. */
export function restoredContent(body: Record<string, unknown>, fields: { id: string; label: string }[]): string {
    const textOf = (key: string) => (typeof body[key] === 'string' ? (body[key] as string).replace(/\s+$/, '') : '')
    const parts: string[] = []
    for (const [index, field] of fields.entries()) {
        const text = textOf(field.id)
        if (text.trim() === '') continue
        parts.push(index === 0 ? text : `## ${field.label}\n\n${text}`)
    }
    const named = new Set(fields.map((field) => field.id))
    for (const key of Object.keys(body)) {
        if (named.has(key) || textOf(key).trim() === '') continue
        parts.push(textOf(key))
    }
    return parts.join('\n\n')
}

/** The page's own rule (DocumentDetail `locked`): a collision to decide, a parked
 *  archive, or no right to write. */
function locked(documentId: string): boolean {
    return documentHead(documentId)?.state === 'conflict' || documentArchiveOnHold(documentId) || !can('ticket:write')
}

async function undo() {
    const what = made()
    clearMadeAspect()
    if (!what || locked(what.documentId)) return
    const mine = resolveId(what.documentId)
    for (const save of [...fieldSaves]) {
        if (resolveId(save.documentId()) === mine) await save.flush().catch(() => {})
    }
    const document = documentById(what.documentId)
    if (!document || document.type !== 'aspect' || locked(what.documentId)) return
    await updateDocument(what.documentId, {
        type: 'normal',
        aspect_type_id: null,
        body: { [CONTENT_KEY]: restoredContent(document.body, what.fields) },
    })
}

export function MadeAspectToast() {
    createEffect(
        () => sync.active,
        (active) => {
            if (!active) clearMadeAspect()
        },
    )
    const offered = () => {
        const what = made()
        return what !== null && !locked(what.documentId)
    }
    return (
        <Show when={shown() > 0}>
            <Toast
                hue="green"
                mark="check"
                title={shown() > 1 ? `Made this an Aspect (${shown()} times).` : 'Made this an Aspect.'}
                detail={made() ? `Your text is now in “${made()!.fieldLabel}”.` : undefined}
                action={offered() ? 'Undo' : undefined}
                onAction={() => void undo()}
                onDismiss={clearMadeAspect}
            />
        </Show>
    )
}
