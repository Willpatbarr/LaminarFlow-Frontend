import { createEffect, createSignal, Show, untrack } from 'solid-js'

import { Toast } from '@/components/ui/Toast'
import { sync } from '@/sync'

/*
┌─ links ─────────────────────────────────────────
│  "Unlinked “X”" with Undo, after an unlink (LKIT-48)
├─ out ───────────────────────────────────────────
│      offerRelink(owner, title, relink)   the section that unlinked offers to link it again
│      withdrawRelink(owner)               the section is going away: so does its offer
│      UnlinkedToast                       the toast, mounted once in the shell
│      clearUnlinkOffer()                  for tests and sign-out
*/
// Unlinking asks nothing; the toast says so, and Undo links it again through the
// section's own link, so the list and the other end follow as with the button. One
// at a time, like every undo toast here, and no timer. The offer belongs to the open
// ticket or document: when its section goes away, so does the offer.

type Offer = { owner: object; title: string; relink: () => void }

const [offer, setOffer] = createSignal<Offer | null>(null, { ownedWrite: true })

export function offerRelink(owner: object, title: string, relink: () => void) {
    setOffer({ owner, title, relink })
}

export function withdrawRelink(owner: object) {
    if (untrack(offer)?.owner === owner) setOffer(null)
}

export function clearUnlinkOffer() {
    setOffer(null)
}

export function UnlinkedToast() {
    // Another account's link must never be offered after signing out.
    createEffect(
        () => sync.active,
        (active) => {
            if (!active) clearUnlinkOffer()
        },
    )

    function undo() {
        const open = offer()
        if (!open) return
        setOffer(null)
        open.relink()
    }

    return (
        <Show when={offer()}>
            {(open) => (
                <Toast
                    hue="blue"
                    mark="check"
                    title={`Unlinked “${open().title}”`}
                    action="Undo"
                    onAction={undo}
                    onDismiss={clearUnlinkOffer}
                />
            )}
        </Show>
    )
}
