/*
┌─ sync ──────────────────────────────────────────
│  ticket.github_updated off the change feed
├─ out ───────────────────────────────────────────
│      GithubEvent                        { ticketId, projectId }
│      onGithubEvent(fn) → off            hear every ticket whose pull requests or CI changed
│      publishGithubFrame(frame)          for the socket: reads a frame, tells the listeners
*/
// What GitHub has on a ticket is not a synced row, and the event says only that it
// changed: whoever shows it asks the server again.

export type GithubEvent = { ticketId: string; projectId: string }

const listeners = new Set<(event: GithubEvent) => void>()

export function onGithubEvent(fn: (event: GithubEvent) => void): () => void {
    listeners.add(fn)
    return () => {
        listeners.delete(fn)
    }
}

/** Reads one change-feed frame; does nothing for any other kind. Never throws. */
export function publishGithubFrame(frame: unknown): void {
    if (typeof frame !== 'object' || frame === null) return
    const { type, ticket_id: ticketId, project_id: projectId } = frame as Record<string, unknown>
    if (type !== 'ticket.github_updated' || typeof ticketId !== 'string' || typeof projectId !== 'string') return
    for (const fn of [...listeners]) {
        try {
            fn({ ticketId, projectId })
        } catch (error) {
            console.error('a GitHub listener failed', error)
        }
    }
}
