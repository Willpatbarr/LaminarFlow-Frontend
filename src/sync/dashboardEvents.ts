/*
┌─ sync ──────────────────────────────────────────
│  what the dashboard hears from the change feed (LFW-2)
├─ out ───────────────────────────────────────────
│      DashboardSignal                    changed (the server's copy) · reconnected · other
│      onDashboardSignal(fn) → off        hear them
│      publishDashboardFrame(frame)       for the socket: a `dashboard.updated` frame, else `other`
│      publishDashboardSignal(signal)     for the store: the feed is live again, or the rows moved
*/
// The dashboard is not a row: it never goes through the engine or the local database. Its
// board listens here, as the Swift app's does to `session.dashboards` (DashboardSync.swift):
// a newer copy is shown, a reconnect asks the server again (nothing missed is replayed),
// and anything else may have given a row made here its real id, so waiting edits are tried.

export type DashboardSignal =
    | { type: 'changed'; version: number; dashboard: { version: number; projects: unknown[] } }
    | { type: 'reconnected' }
    | { type: 'other' }

const listeners = new Set<(signal: DashboardSignal) => void>()

export function onDashboardSignal(fn: (signal: DashboardSignal) => void): () => void {
    listeners.add(fn)
    return () => {
        listeners.delete(fn)
    }
}

export function publishDashboardSignal(signal: DashboardSignal): void {
    for (const fn of [...listeners]) {
        try {
            fn(signal)
        } catch (error) {
            console.error('a dashboard listener failed', error)
        }
    }
}

/** Reads one change-feed frame. Never throws. */
export function publishDashboardFrame(frame: unknown): void {
    if (listeners.size === 0 || typeof frame !== 'object' || frame === null) return
    const { type, dashboard } = frame as Record<string, unknown>
    if (type !== 'dashboard.updated') return publishDashboardSignal({ type: 'other' })
    if (typeof dashboard !== 'object' || dashboard === null) return
    const body = dashboard as { version?: unknown; projects?: unknown }
    if (typeof body.version !== 'number' || !Array.isArray(body.projects)) return
    publishDashboardSignal({ type: 'changed', version: body.version, dashboard: { version: body.version, projects: body.projects } })
}

/** Where a dashboard is kept in this browser: `lf-dashboard-<account id>` (and `-unreadable`). */
export const DASHBOARD_KEY_PREFIX = 'lf-dashboard-'

/** Forgets every account's dashboard copy but `keep`'s. On logout, as the database is
 *  emptied: the next person at this browser must find nothing of the last one's. */
export function forgetDashboards(keep?: string): void {
    try {
        const doomed: string[] = []
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i)
            if (!key?.startsWith(DASHBOARD_KEY_PREFIX)) continue
            if (keep && (key === `${DASHBOARD_KEY_PREFIX}${keep}` || key === `${DASHBOARD_KEY_PREFIX}${keep}-unreadable`)) continue
            doomed.push(key)
        }
        for (const key of doomed) localStorage.removeItem(key)
    } catch {
        // No storage here: nothing was kept.
    }
}
