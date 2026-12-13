import { createStore, flush, untrack } from 'solid-js'

import { api } from '@/api/client'
import { classify } from '@/api/errors'
import { toProblem } from '@/api/problem'
import type { components } from '@/api/schema'

/*
╔═ session.ts ══════════════════════════════════════════════════════════════════════════
║  auth · who is logged in
╠═ declares ════════════════════════════════════════════════════════════════════════════
║      session      reactive { status, me }, read-only from outside
║      refresh      GET /auth/me, then set the state from the answer
║      markExpired  the session ended while the user was in the app (the sync layer calls it)
║      recheckExpired  while that banner shows: ask /auth/me again, and clear it if the session is fine
║      login        POST /auth/login, then refresh
║      register     POST /auth/register, then refresh
║      logout       POST /auth/logout, then clear - clears even if the request fails
║      loggedOutElsewhere  a page restored from Back/forward after a logout: drop the stale session
║      wasExplicitLogout   did this page's user log out on purpose (the guard skips returnTo)
║      signedInElsewhere   another tab signed in: reload if it is someone else, recover if it is us
║      onLogout     register a function to run after the store is cleared
║      onSignedInElsewhereAsOther  register a function to run before that reload
║      can          does the signed-in account hold this permission
╠═ reached from ════════════════════════════════════════════════════════════════════════
║      the login and sign-up forms, route guards, the sync engine
╚═══════════════════════════════════════════════════════════════════════════════════════
*/

export type Me = components['schemas']['MeOutputBody']

// `unknown` is "have not asked yet", which is a different fact from
// `anonymous` ("asked, and nobody is logged in"). A guard that treats them the
// same would bounce a logged-in user to /login on every page load.
export type SessionStatus = 'unknown' | 'anonymous' | 'authenticated'

export type SessionState = {
    status: SessionStatus
    me: Me | null
    /** The session ended while the user was in the app. `status` stays
     *  `authenticated` and `me` stays, on purpose: that is what keeps the route
     *  guard from sending them to /login mid-action, and what lets the banner
     *  prefill their email. Signing in again clears it. Never true for a visitor
     *  who arrived with no session - that is `anonymous`, and redirects. */
    expired: boolean
    /** Why the first /auth/me did not answer, while `status` is still
     *  `unknown`. The shell shows "can't reach the server" with a retry. */
    loadFailure: 'network' | 'server' | null
}

// Set by an explicit logout, in localStorage so that a page frozen in the
// back/forward cache (whose JS state still says "signed in") and other tabs can
// learn that the session is gone on purpose, not expired. Cleared by the next
// sign-in. Best effort: storage can be blocked, and then the old behaviour
// (a 401 reads as an expiry) is what remains.
const LOGGED_OUT_KEY = 'lf:logged-out'

function markLoggedOutMarker(on: boolean) {
    try {
        if (on) localStorage.setItem(LOGGED_OUT_KEY, String(Date.now()))
        else localStorage.removeItem(LOGGED_OUT_KEY)
    } catch {
        // Storage unavailable: nothing to remember it in.
    }
}

function loggedOutMarker(): boolean {
    try {
        return localStorage.getItem(LOGGED_OUT_KEY) !== null
    } catch {
        return false
    }
}

// Who this browser last saw signed in, and when, written by every tab each time
// it learns it is signed in (LMFO-88). The cookie is shared by every tab, so a
// sign-in in one tab is a sign-in in all of them: another tab that still shows
// a different account must not keep working as if nothing happened, because its
// edits would now go out under the new account. The time is in the value so
// that signing in again as the same account is still news (storage events only
// fire on a change). Best effort, like the logout marker.
export const SIGNED_IN_KEY = 'lf:signed-in'

function markSignedIn(accountId: string) {
    try {
        localStorage.setItem(SIGNED_IN_KEY, JSON.stringify({ account_id: accountId, at: Date.now() }))
    } catch {
        // Storage unavailable: other tabs find out at their next request.
    }
}

/** The account in a `SIGNED_IN_KEY` value, or null for anything else. */
function signedInAccount(raw: string | null): string | null {
    if (!raw) return null
    try {
        const value: unknown = JSON.parse(raw)
        const accountId = (value as { account_id?: unknown } | null)?.account_id
        return typeof accountId === 'string' ? accountId : null
    } catch {
        return null
    }
}

/** What `SIGNED_IN_KEY` holds now, for a page that was frozen and missed the event. */
export function signedInMarker(): string | null {
    try {
        return localStorage.getItem(SIGNED_IN_KEY)
    } catch {
        return null
    }
}

// True in the document where the user chose to log out, until they sign in
// again. In memory on purpose: a fresh visit in a new document with no session
// is a genuine signed-out visit and keeps its returnTo (LAM-63).
let explicitLogout = false

/** Did the user log out on purpose in this page. The route guard reads it so the
 *  page they left is not offered as the place to come back to. */
export function wasExplicitLogout(): boolean {
    return explicitLogout
}

// The browser holds the session cookie (HttpOnly, so this code could not read
// it if it wanted to); this store holds only the "who am I" answer. Passwords
// never reach it.
const [state, setState] = createStore<SessionState>({
    status: 'unknown',
    me: null,
    expired: false,
    loadFailure: null,
})

// The store itself, typed read-only: writes go through the functions below so
// `status` and `me` cannot drift apart. It is plain module state rather than
// context, so non-component code (the sync engine) can read it too.
export const session: Readonly<SessionState> = state

// Solid 2 batches writes: a read straight after a write still sees the old
// value until the next flush. Outside a component nothing else triggers one
// before the caller's next line, so every write here flushes explicitly.
function set(status: SessionStatus, me: Me | null) {
    setState((draft) => {
        draft.status = status
        draft.me = me
        // Any answer about who is signed in ends a pending expiry: a new
        // session replaces it, and anonymous has nothing left to expire.
        draft.expired = false
        draft.loadFailure = null
    })
    if (status === 'authenticated') {
        explicitLogout = false
        markLoggedOutMarker(false)
        if (me) markSignedIn(me.account_id)
    }
    flush()
}

/** The server turned this session down (401) while someone was using the app.
 *  Keeps them where they are; the banner asks them to sign in again. A no-op
 *  unless they are signed in - an anonymous visitor is redirected instead. */
export function markExpired(): void {
    // Called from effects, where a bare read warns and `flush()` is a no-op:
    // the read is a one-off check and the write is picked up by the flush that
    // is already running.
    if (untrack(() => state.status !== 'authenticated' || state.expired)) return
    // A 401 after the user logged out (a send that was in flight, a page
    // restored from the back/forward cache) is the logout, not an expiry.
    if (explicitLogout || loggedOutMarker()) return
    setState((draft) => {
        draft.expired = true
    })
}

let rechecking: Promise<void> | null = null

/** For when the "signed out" banner is showing and the session may in fact be
 *  fine: a 401 that was the server's passing trouble, or a sign-in made in
 *  another tab. Asks /auth/me once. A 200 is handled exactly as a sign-in is
 *  (`set` ends the expiry): the same account lets the sync layer resume what it
 *  was holding, a different one is the different-account path it already has.
 *  A 401, any other answer, or no answer leaves the banner as it was. Does
 *  nothing when no banner is showing, and never rejects. */
export function recheckExpired(): Promise<void> {
    if (rechecking) return rechecking
    if (untrack(() => !state.expired)) return Promise.resolve()
    rechecking = (async () => {
        try {
            const { data } = await api.GET('/api/v1/auth/me', { cache: 'no-store' })
            // The user may have signed in through the banner, or logged out,
            // while this was on the wire; either already settled it.
            if (data && untrack(() => state.expired)) set('authenticated', data)
        } catch {
            // Unreachable is not "signed in" and not "signed out": nothing to say.
        }
    })().finally(() => {
        rechecking = null
    })
    return rechecking
}

// 401 is an answer ("nobody is logged in"), so it resolves. Anything else - a
// 500, a dropped connection - is not an answer, so it throws and leaves the
// state as it was rather than logging a signed-in user out on a blip.
//
// `cache: 'no-store'`: "who is signed in" must never come from the browser's
// HTTP cache. On Back/forward the browser reuses cached responses whatever
// their age, so after a logout the page would be handed the old signed-in
// answer, draw the shell, and then meet a 401 on its first sync (LAM-205).
export async function refresh(): Promise<void> {
    const { data, error, response } = await api.GET('/api/v1/auth/me', { cache: 'no-store' }).catch((failure: unknown) => {
        noteLoadFailure('network')
        throw failure
    })
    if (data) {
        set('authenticated', data)
        return
    }
    if (classify(response) === 'unauthorized') {
        set('anonymous', null)
        return
    }
    // An answer that is not 401 and not a session: the server is there and unwell.
    noteLoadFailure('server')
    throw toProblem(response, error)
}

// Only the very first answer matters here: once we know who is signed in, a
// later failed check changes nothing on screen.
function noteLoadFailure(kind: 'network' | 'server') {
    if (state.status !== 'unknown') return
    setState((draft) => {
        draft.loadFailure = kind
    })
    flush()
}

// Both endpoints set the cookie, but neither returns the permissions, so a
// success is followed by /auth/me rather than assembled from the response.
export async function login(email: string, password: string): Promise<void> {
    const { error, response } = await api.POST('/api/v1/auth/login', {
        body: { email, password },
    })
    if (error) throw toProblem(response, error)
    await refresh()
}

export async function register(email: string, password: string, displayName: string): Promise<void> {
    const { error, response } = await api.POST('/api/v1/auth/register', {
        body: { email, password, display_name: displayName },
    })
    if (error) throw toProblem(response, error)
    await refresh()
}

// Who to tell once the store is cleared. A registration point rather than an
// import, so the sync layer can wipe its local data on logout without this
// feature knowing it exists.
const logoutHooks = new Set<() => void | Promise<void>>()

/** Runs `fn` after every logout, once the session store is cleared. Returns
 *  the function that unregisters it. A hook that throws is logged and does not
 *  stop the others or the logout. */
export function onLogout(fn: () => void | Promise<void>): () => void {
    logoutHooks.add(fn)
    return () => {
        logoutHooks.delete(fn)
    }
}

// The user asked to leave, so this never leaves them signed in locally: a 401
// (the session was already gone), a 5xx, and a dropped connection all end the
// same way, with the store cleared and the hooks run. The catch is that a
// failed request means the server may still hold the session, so the cookie
// can sign them straight back in on the next load; that is logged, not hidden.
// It does not reject, so a caller can navigate to /login unconditionally.
export async function logout(): Promise<void> {
    // First, before anything is awaited: a request that fails with 401 while
    // this runs must not read as the session expiring.
    explicitLogout = true
    markLoggedOutMarker(true)
    try {
        const { error, response } = await api.POST('/api/v1/auth/logout')
        if (error && classify(response) !== 'unauthorized') throw toProblem(response, error)
    } catch (failure) {
        console.error('logout request failed; signing out locally anyway', failure)
    }
    set('anonymous', null)

    // Hooks wipe local data, which must happen whatever the server said, and
    // must not depend on each other.
    await runHooks(logoutHooks, 'a logout hook failed')
}

// `async` so a hook that throws before its first await still lands in
// allSettled instead of escaping the map.
async function runHooks(hooks: Set<() => void | Promise<void>>, failure: string): Promise<void> {
    const results = await Promise.allSettled([...hooks].map(async (hook) => hook()))
    for (const result of results) {
        if (result.status === 'rejected') console.error(failure, result.reason)
    }
}

// Who to tell before the page reloads for another tab's sign-in as someone
// else. The sync layer stops its engine here, so nothing this page still holds
// for the old account is sent under the new one's cookie.
const switchHooks = new Set<() => void | Promise<void>>()

/** Runs `fn` (and waits for it) when another tab has signed in as a different
 *  account, just before this page reloads. Returns the function that
 *  unregisters it. */
export function onSignedInElsewhereAsOther(fn: () => void | Promise<void>): () => void {
    switchHooks.add(fn)
    return () => {
        switchHooks.delete(fn)
    }
}

/** Another tab signed in (`raw` is the new `SIGNED_IN_KEY` value; LMFO-88).
 *  - This page shows a different account: what is on screen, and anything not
 *    yet sent, belongs to someone the cookie no longer speaks for. The hooks
 *    stop the work, then the page reloads and comes back as the new account.
 *  - The same account, with the "signed out" banner up: the session is good
 *    again, so the banner is re-checked (and clears) at once.
 *  - Signed out here: ask who the cookie belongs to now, so this tab follows.
 *  Anything else (the same account and nothing wrong, or the first answer
 *  still on its way) needs nothing. Never rejects. */
export async function signedInElsewhere(raw: string | null, reload: () => void = () => location.reload()): Promise<void> {
    const accountId = signedInAccount(raw)
    if (!accountId) return
    const { status, mine, expired } = untrack(() => ({
        status: state.status,
        mine: state.me?.account_id ?? null,
        expired: state.expired,
    }))
    if (status === 'anonymous') {
        await refresh().catch((error: unknown) => console.error('could not load the session', error))
        return
    }
    if (status !== 'authenticated') return
    if (mine === accountId) {
        if (expired) await recheckExpired()
        return
    }
    await runHooks(switchHooks, 'an account-switch hook failed')
    reload()
}

/** A page that was kept in the back/forward cache (or another tab) still thinks
 *  it is signed in, but the user logged out elsewhere on purpose. Treats the
 *  session as gone - not expired - so the guard sends it to /login. The local
 *  data was already wiped by the tab that logged out. Does nothing otherwise. */
export function loggedOutElsewhere(): void {
    if (untrack(() => state.status !== 'authenticated') || !loggedOutMarker()) return
    explicitLogout = true
    set('anonymous', null)
}

// Hides actions; it does not guard them. The server re-checks every request,
// so a stale or tampered list can only show a button that then fails with 403.
export function can(permission: string): boolean {
    return state.me?.permissions.includes(permission) ?? false
}

/** The tooltip for a control the user may not use: "You don't have permission
 *  to <action>.", or undefined when they may. Meant for `Button`'s
 *  `disabledReason`, so every gate says the same thing the same way. */
export function denial(permission: string, action: string): string | undefined {
    return can(permission) ? undefined : `You don't have permission to ${action}.`
}
