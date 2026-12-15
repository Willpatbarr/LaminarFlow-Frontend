import type { JoinOutcome } from '@/sync'

/*
┌─ teams ─────────────────────────────────────────
│  invite codes as people type them, and what to say when one does not work (ADR 0009)
├─ out ───────────────────────────────────────────
│      normalizeCode        "abcde fghjk" / "ABCDE-FGHJK"  →  "ABCDEFGHJK"
│      codeShapeProblem     why typed text cannot be a code, or undefined
│      describeJoinFailure  a failed JoinOutcome  →  one plain sentence
│      waitText             seconds  →  "3 minutes"
│      JOIN_MESSAGES        every sentence, for the Mac app to match
*/
// The server ignores case, spaces and dashes; so does this, so a code pasted from a
// chat message with a stray space works. The shape is checked here first only so a
// half-pasted code is not spent against the server's limit of wrong tries.

export const CODE_LENGTH = 10
const ALPHABET = /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]*$/

export const JOIN_MESSAGES = {
    shape: 'Invite codes are 10 letters and numbers, like ABCDE-FGHJK.',
    notFound: 'No team has that code. Check it and try again.',
    throttled: (wait: string | null) =>
        wait ? `Too many wrong codes. Try again in ${wait}.` : 'Too many wrong codes. Try again later.',
    offline: "Joining a team needs a connection. Try again when you're online.",
    signedOut: "You've been signed out. Sign in from the banner above, then try again.",
    refused: "The server didn't accept that code. Check it and try again.",
    server: 'That did not work. The server had a problem; try again in a moment.',
    joined: (team: string) => `Joined ${team}`,
    already: (team: string) => `You're already in ${team}`,
} as const

export function normalizeCode(raw: string): string {
    return raw.replace(/[\s\-‐-―]/g, '').toUpperCase()
}

/** Undefined when the text could be a code (or is still empty). */
export function codeShapeProblem(raw: string): string | undefined {
    const code = normalizeCode(raw)
    if (code === '') return undefined
    return code.length === CODE_LENGTH && ALPHABET.test(code) ? undefined : JOIN_MESSAGES.shape
}

/** "45 seconds", "1 minute", "7 minutes": rounded up, so it is never too soon. */
export function waitText(seconds: number): string {
    if (seconds < 60) {
        const s = Math.max(1, Math.ceil(seconds))
        return s === 1 ? '1 second' : `${s} seconds`
    }
    const minutes = Math.ceil(seconds / 60)
    return minutes === 1 ? '1 minute' : `${minutes} minutes`
}

export function describeJoinFailure(outcome: Extract<JoinOutcome, { ok: false }>): string {
    switch (outcome.reason) {
        case 'not_found':
            return JOIN_MESSAGES.notFound
        case 'throttled':
            return JOIN_MESSAGES.throttled(outcome.retryAfter ? waitText(outcome.retryAfter) : null)
        case 'offline':
            return JOIN_MESSAGES.offline
        case 'signed_out':
            return JOIN_MESSAGES.signedOut
        case 'refused':
            return JOIN_MESSAGES.refused
        default:
            return JOIN_MESSAGES.server
    }
}
