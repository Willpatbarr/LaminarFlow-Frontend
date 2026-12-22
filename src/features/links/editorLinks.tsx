import { createEffect, createRoot, onSettled } from 'solid-js'
import { useNavigate } from '@solidjs/router'

import { setEditorLinks, titlesChanged, type LinkRef, type LinkTarget } from '@/components/editor/internalLinks'
import { documentById, isTempId, resolveId, sync, ticketById } from '@/sync'

/*
┌─ links ─────────────────────────────────────────
│  the app's side of internal links in the editor (LAM-108): titles, going to a
│  target, and what can be linked, all from the local store
├─ out ───────────────────────────────────────────
│      useEditorLinks()   registers them with the editor while the shell is mounted
│      titleOf(ref)       the target's current title, if the store has it
│      candidates()       everything that can be linked
│      linkable(ref)      the target under its real id, or null while it is unsent
*/
// Offline-first: nothing here asks the server. A target that has not synced
// has no title yet, and the chip falls back to the label written in the text.

export function titleOf(ref: LinkRef): string | undefined {
    switch (ref.kind) {
        case 'ticket':
            return ticketById(ref.id)?.title
        case 'document':
            return documentById(ref.id)?.title
        case 'project':
            return sync.projects.find((project) => project.id === ref.id)?.name
    }
}

/** Everything that can be linked. Not yet-unsent items: their temporary id
 *  would be written into the text and stop working once the server renames it. */
export function candidates(): LinkTarget[] {
    const all: LinkTarget[] = [
        ...sync.tickets.map((t) => ({ kind: 'ticket' as const, id: t.id, title: t.title })),
        ...sync.documents.map((d) => ({ kind: 'document' as const, id: d.id, title: d.title })),
        ...sync.projects.map((p) => ({ kind: 'project' as const, id: p.id, title: p.name })),
    ]
    return all.filter((target) => !isTempId(target.id))
}

/** A pasted address may hold a temporary id: the real one once the server has
 *  answered, and until then nothing to link to, as in `candidates`. */
export function linkable(ref: LinkRef): LinkRef | null {
    const id = resolveId(ref.id)
    return isTempId(id) ? null : { ...ref, id }
}

// Tells the chips on screen when a title they may show has changed. One
// watcher for the app, not one per chip. Its compute is a key over every title.
createRoot(() => {
    createEffect(
        () =>
            [sync.tickets.map((t) => t.title), sync.documents.map((d) => d.title), sync.projects.map((p) => p.name)]
                .map((titles) => titles.join('\u0000'))
                .join('\u0001'),
        () => titlesChanged(),
    )
})

export function useEditorLinks() {
    const navigate = useNavigate()
    onSettled(() => {
        setEditorLinks({ titleOf, open: (route) => navigate(route), targets: candidates, linkable })
        return () => setEditorLinks(null)
    })
}
