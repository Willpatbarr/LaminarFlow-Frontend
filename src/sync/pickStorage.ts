/*
┌─ sync ──────────────────────────────────────────
│  pickStorage: where the team-and-project pick (LFW-3) is kept in this browser
├─ out ───────────────────────────────────────────
│      StoredPick, PICK_KEY_PREFIX, readStoredPick, writeStoredPick, forgetPicks
├─ example ───────────────────────────────────────
│      localStorage   lf-pick-<account id> = {"team":"<uuid>|all","project":"<uuid>|null"}
│      sessionStorage the same key: this tab's own pick
*/
// Two copies, by account. The tab's own (sessionStorage) is what a reload of that tab
// comes back to; the browser's (localStorage) is the newest pick made in any tab, and is
// what a new tab starts on. An open tab is never moved by a pick made in another one:
// its address says what it shows, and that is not changed behind it.
//
// Only ids are kept (opaque UUIDs or "all"), never names. A logout forgets every copy.

export type StoredPick = { team: string | null; project: string | null }

export const PICK_KEY_PREFIX = 'lf-pick-'

const keyOf = (accountId: string) => `${PICK_KEY_PREFIX}${accountId}`

function parse(raw: string | null): StoredPick | null {
    if (!raw) return null
    try {
        const value = JSON.parse(raw) as Partial<StoredPick>
        const team = typeof value.team === 'string' ? value.team : null
        const project = typeof value.project === 'string' ? value.project : null
        return team === null && project === null ? null : { team, project }
    } catch {
        return null
    }
}

function storages(): Storage[] {
    const found: Storage[] = []
    try {
        if (typeof sessionStorage !== 'undefined') found.push(sessionStorage)
    } catch {
        // Blocked: this tab keeps no copy of its own.
    }
    try {
        if (typeof localStorage !== 'undefined') found.push(localStorage)
    } catch {
        // Blocked: nothing outlives the tab.
    }
    return found
}

/** This tab's pick, else the newest from any tab, else null. */
export function readStoredPick(accountId: string): StoredPick | null {
    for (const storage of storages()) {
        try {
            const found = parse(storage.getItem(keyOf(accountId)))
            if (found) return found
        } catch {
            // Unreadable here: try the next.
        }
    }
    return null
}

export function writeStoredPick(accountId: string, pick: StoredPick): void {
    const raw = JSON.stringify({ team: pick.team, project: pick.project })
    for (const storage of storages()) {
        try {
            storage.setItem(keyOf(accountId), raw)
        } catch {
            // Full or blocked: the pick lasts as long as the page.
        }
    }
}

/** Forgets every account's pick but `keep`'s. On logout, and when another account signs in. */
export function forgetPicks(keep?: string): void {
    for (const storage of storages()) {
        try {
            const doomed: string[] = []
            for (let i = 0; i < storage.length; i++) {
                const key = storage.key(i)
                if (key?.startsWith(PICK_KEY_PREFIX) && !(keep && key === keyOf(keep))) doomed.push(key)
            }
            for (const key of doomed) storage.removeItem(key)
        } catch {
            // Nothing kept here.
        }
    }
}
