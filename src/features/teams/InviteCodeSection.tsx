import { createEffect, createSignal, onCleanup, Show } from 'solid-js'

import { Button } from '@/components/ui/Button'
import { Icon } from '@/components/ui/icons/Icon'
import { Modal } from '@/components/ui/Modal'
import type { TeamRole } from '@/sync'

import { readInviteCode, replaceInviteCode, type CodeResult } from './api'
import './teams.css'

/*
┌─ teams ─────────────────────────────────────────
│  team settings' "Invite code": the code, Copy, Replace code (ADR 0009)
├─ out ───────────────────────────────────────────
│      InviteCodeSection   <InviteCodeSection teamId role />
│      INVITE_MESSAGES     every sentence, for the Mac app to match
*/
// For an owner or admin. A plain member sees nothing: the section is not drawn. A role
// not known yet (a team that arrived on `team.updated`) asks the server, and the
// section appears only if the server hands over the code.
//
// The code is read when the section mounts and kept in this component only.

export const INVITE_MESSAGES = {
    heading: 'Invite code',
    help: 'Anyone who enters this code joins the team as a member. Give it to the people you want in the team.',
    loading: 'Loading the invite code…',
    offline: "The invite code needs a connection. Try again when you're online.",
    server: "Couldn't load the invite code. Try again in a moment.",
    copy: 'Copy code',
    copied: 'Copied',
    copiedStatus: 'Invite code copied to clipboard.',
    copyFailed: 'Could not copy. Select the code and copy it by hand.',
    replace: 'Replace code',
    confirmTitle: 'Replace the invite code?',
    confirmConsequence: 'The current code stops working at once. Nobody already in the team is removed.',
    replaceFailed: "Couldn't replace the code. Try again in a moment.",
    replaceOffline: "Replacing the code needs a connection. Try again when you're online.",
    replaced: 'Code replaced. The old one no longer works.',
} as const

const COPIED_MS = 3000

type State = { kind: 'loading' } | { kind: 'shown'; code: string } | { kind: 'hidden' } | { kind: 'failed'; message: string }

export function InviteCodeSection(props: { teamId: string; role: TeamRole | null | undefined }) {
    const allowed = () => props.role === 'owner' || props.role === 'admin'
    const unknown = () => props.role === null || props.role === undefined
    return (
        <Show when={allowed() || unknown()}>
            <InviteCode teamId={props.teamId} quietUntilShown={unknown()} />
        </Show>
    )
}

function InviteCode(props: { teamId: string; quietUntilShown: boolean }) {
    const [state, setState] = createSignal<State>({ kind: 'loading' })
    const [copied, setCopied] = createSignal(false)
    const [note, setNote] = createSignal('')
    const [confirming, setConfirming] = createSignal(false)
    const [replacing, setReplacing] = createSignal(false)
    let revert: ReturnType<typeof setTimeout> | undefined
    let alive = true
    onCleanup(() => {
        alive = false
        clearTimeout(revert)
    })

    function show(result: CodeResult, offlineMessage: string, serverMessage: string) {
        if (!alive) return
        if (result.ok) setState({ kind: 'shown', code: result.code })
        else if (result.reason === 'not_admin' || result.reason === 'gone') setState({ kind: 'hidden' })
        else setState({ kind: 'failed', message: result.reason === 'offline' ? offlineMessage : serverMessage })
    }

    let shownFor = ''
    async function load(teamId: string) {
        shownFor = teamId
        setState({ kind: 'loading' })
        const result = await readInviteCode(teamId)
        if (teamId === shownFor) show(result, INVITE_MESSAGES.offline, INVITE_MESSAGES.server)
    }
    // Again whenever the page moves to another team's settings without a remount.
    createEffect(
        () => props.teamId,
        (teamId) => {
            setCopied(false)
            setNote('')
            void load(teamId)
        },
    )

    async function copy(code: string) {
        try {
            await navigator.clipboard.writeText(code)
            setNote(INVITE_MESSAGES.copiedStatus)
            setCopied(true)
            clearTimeout(revert)
            revert = setTimeout(() => {
                setCopied(false)
                setNote('')
            }, COPIED_MS)
        } catch {
            setNote(INVITE_MESSAGES.copyFailed)
        }
    }

    async function replace() {
        setReplacing(true)
        const result = await replaceInviteCode(shownFor)
        if (!alive) return
        setReplacing(false)
        setConfirming(false)
        if (result.ok) {
            setState({ kind: 'shown', code: result.code })
            setCopied(false)
            setNote(INVITE_MESSAGES.replaced)
        } else if (result.reason === 'not_admin' || result.reason === 'gone') setState({ kind: 'hidden' })
        else setNote(result.reason === 'offline' ? INVITE_MESSAGES.replaceOffline : INVITE_MESSAGES.replaceFailed)
    }

    // A role not known yet draws nothing until the server says this person may see the code.
    const drawn = () => state().kind !== 'hidden' && !(props.quietUntilShown && state().kind !== 'shown')

    return (
        <Show when={drawn()}>
            <section class="settings__section invite-code" aria-labelledby="invite-code-heading">
                <h2 id="invite-code-heading" class="t-section">
                    {INVITE_MESSAGES.heading}
                </h2>
                <p class="t-meta">{INVITE_MESSAGES.help}</p>
                <Show when={state().kind === 'loading'}>
                    <p class="t-meta" role="status">
                        {INVITE_MESSAGES.loading}
                    </p>
                </Show>
                <Show when={(() => { const s = state(); return s.kind === 'failed' ? s : undefined })()}>
                    {(failed) => (
                        <>
                            <p class="t-body invite-code__problem" role="alert">
                                {failed().message}
                            </p>
                            <div>
                                <Button variant="secondary" onClick={() => void load(shownFor)}>
                                    Try again
                                </Button>
                            </div>
                        </>
                    )}
                </Show>
                <Show when={(() => { const s = state(); return s.kind === 'shown' ? s.code : undefined })()}>
                    {(code) => (
                        <>
                            <p class="invite-code__code" data-invite-code>
                                {code()}
                            </p>
                            <div class="invite-code__actions">
                                <Button variant="secondary" onClick={() => void copy(code())}>
                                    <Show when={copied()} fallback={INVITE_MESSAGES.copy}>
                                        <span class="invite-code__copied">
                                            <Icon name="check" size={16} /> {INVITE_MESSAGES.copied}
                                        </span>
                                    </Show>
                                </Button>
                                <Button variant="ghost" onClick={() => setConfirming(true)}>
                                    {INVITE_MESSAGES.replace}
                                </Button>
                            </div>
                        </>
                    )}
                </Show>
                <p class="t-meta" role="status">
                    {note()}
                </p>
            </section>
            <Show when={confirming()}>
                <Modal
                    title={INVITE_MESSAGES.confirmTitle}
                    consequence={INVITE_MESSAGES.confirmConsequence}
                    confirm={replacing() ? 'Replacing…' : INVITE_MESSAGES.replace}
                    confirmDisabled={replacing()}
                    onConfirm={() => void replace()}
                    onCancel={() => setConfirming(false)}
                />
            </Show>
        </Show>
    )
}
