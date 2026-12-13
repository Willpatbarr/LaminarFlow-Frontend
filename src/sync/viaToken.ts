/*
┌─ sync ──────────────────────────────────────────
│  which API token a write was made with (LFW-109)
├─ out ───────────────────────────────────────────
│      ViaToken                 { id, label } as the server sends it
│      readViaToken(value)      the object, or null for anything else
│      withToken(name, via)     "You (via token CI agent)", or the name alone
│                               ("(via a token)" for a blank label)
*/
// A token acts as its owner, so an agent using a person's own token writes as
// that person. The server stamps activity entries, comments and review requests
// with `via_token` so a screen can tell those writes from the person's own.
// Null (or absent, on rows stored and entries sent before it existed) is a
// browser or app session write: the name is shown alone.

export type ViaToken = { id: string | null; label: string }

/** Never throws: a malformed value reads as no token, so the row still shows. */
export function readViaToken(value: unknown): ViaToken | null {
    if (typeof value !== 'object' || value === null) return null
    const { id, label } = value as Record<string, unknown>
    if (typeof label !== 'string') return null
    return { id: typeof id === 'string' ? id : null, label }
}

/** The one wording every screen uses for a write made through a token. */
export function withToken(name: string, via: unknown): string {
    const token = readViaToken(via)
    if (!token) return name
    const label = token.label.trim()
    return label === '' ? `${name} (via a token)` : `${name} (via token ${label})`
}
