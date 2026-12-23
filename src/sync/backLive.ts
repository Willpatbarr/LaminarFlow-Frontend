import { createEffect, untrack } from 'solid-js'

import { sync } from './store'

/*
┌─ sync ──────────────────────────────────────────
│  for lists that are asked for and not synced: ask again once connected (LFW-72)
├─ out ───────────────────────────────────────────
│      onBackLive(fn, loading?)   call in a component: runs `fn` each time the change feed goes live
├─ example ───────────────────────────────────────
│      onBackLive(() => void reload())
*/
// `sync.connection` and not the window's `online` event: that one says there is a
// network, not that the server can be reached. Not run for a feed that is already
// live when the component is made: the component has just asked. Nor for the first
// time it goes live while `loading()` (the component's own request is on the wire):
// on every fresh page load the feed connects as the page asks, and that answer is
// on its way (LFW-126).
export function onBackLive(fn: () => void, loading?: () => boolean): void {
    let wasLive = untrack(() => sync.connection === 'live')
    // Made while the feed is live: no page-load race to skip.
    let first = !wasLive
    createEffect(
        () => sync.connection === 'live',
        (live) => {
            const back = live && !wasLive
            wasLive = live
            if (!back) return
            const skip = first && loading?.() === true
            first = false
            if (!skip) fn()
        },
    )
}
