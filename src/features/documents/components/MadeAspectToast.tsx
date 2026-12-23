import { createEffect, createSignal, Show } from 'solid-js'

import { Toast } from '@/components/ui/Toast'
import { CONTENT_KEY } from '../content'
import { documentById, sync, updateDocument } from '@/sync'

// "Made this an Aspect." as a toast, not a line above the title (LAM-216). Module
// level because the page that says it and the shell's toast area are in different
// parts of the tree. No timer, as with every toast here: it stays until dismissed.
//
// The page changes shape, so the toast says where the text went and offers Undo
// (LKIT-56): the document becomes a normal one again, its text what that field holds
// then, so words typed there since are kept.
const [shown, setShown] = createSignal(0)

/** The document that became an Aspect, and the field its text went into. */
export type MadeAspect = { documentId: string; fieldId: string; fieldLabel: string }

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

async function undo() {
    const what = made()
    clearMadeAspect()
    if (!what) return
    const document = documentById(what.documentId)
    if (!document || document.type !== 'aspect') return
    const value = document.body[what.fieldId]
    await updateDocument(what.documentId, {
        type: 'normal',
        aspect_type_id: null,
        body: { [CONTENT_KEY]: typeof value === 'string' ? value : '' },
    })
}

export function MadeAspectToast() {
    createEffect(
        () => sync.active,
        (active) => {
            if (!active) clearMadeAspect()
        },
    )
    return (
        <Show when={shown() > 0}>
            <Toast
                hue="green"
                mark="check"
                title={shown() > 1 ? `Made this an Aspect (${shown()} times).` : 'Made this an Aspect.'}
                detail={made() ? `Your text is now in “${made()!.fieldLabel}”.` : undefined}
                action={made() ? 'Undo' : undefined}
                onAction={() => void undo()}
                onDismiss={clearMadeAspect}
            />
        </Show>
    )
}
