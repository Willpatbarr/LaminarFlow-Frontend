import { createEffect, untrack } from 'solid-js'

import { sync } from './store'

/*
┌─ sync ──────────────────────────────────────────
│  for lists that are asked for and not synced: ask again once connected (LFW-72)
├─ out ───────────────────────────────────────────
│      onBackLive(fn)   call in a component: runs `fn` each time the change feed goes live
├─ example ───────────────────────────────────────
│      onBackLive(() => void reload())
*/
// `sync.connection` and not the window's `online` event: that one says there is a
// network, not that the server can be reached. Not run for a feed that is already
// live when the component is made: the component has just asked.
export function onBackLive(fn: () => void): void {
    let wasLive = untrack(() => sync.connection === 'live')
    createEffect(
        () => sync.connection === 'live',
        (live) => {
            const back = live && !wasLive
            wasLive = live
            if (back) fn()
        },
    )
}
