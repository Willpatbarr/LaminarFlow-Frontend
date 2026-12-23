import { useNavigate } from '@solidjs/router'
import {
    createEffect,
    onCleanup,
    createMemo,
    createSignal,
    createUniqueId,
    Match,
    onSettled,
    Show,
    Switch,
    untrack,
} from 'solid-js'

import { MarkdownEditor } from '@/components/editor/MarkdownEditor'
import { can, denial } from '@/features/auth'
import { Button } from '@/components/ui/Button'
import { ensureMembers, ensureTeamMembers, memberName, teamMembers } from '@/features/members/members'
import { Modal } from '@/components/ui/Modal'
import { SkeletonBox, SkeletonLine } from '@/components/ui/Skeleton'
import {
    archiveOnHold,
    discard,
    keepTheirs as keepTheirsOf,
    epicsForProject,
        milestonesForProject,
    sprintsForProject,
    isLoading,
    keepAsNew,
    resolveTicketId,
    retry,
    statusesForProject,
    sync,
    ticketById,
    ticketHead,
    ticketSyncState,
    updateTicket,
    type Ticket,
} from '@/sync'

import { useScope, useShortcut } from '@/features/shortcuts/registry'
import { NewHierarchyDialog } from '@/features/hierarchy/NewHierarchyDialog'
import type { Kind } from '@/features/hierarchy/kinds'
import { ActivityFeed } from '@/features/activity/ActivityFeed'
import { AttachmentList } from '@/features/attachments/AttachmentList'
import { imageUploader } from '@/features/attachments/upload'
import { createAutosave } from '@/features/documents/autosave'
import { CommentThread } from '@/features/comments/CommentThread'
import { LinkedDocuments } from '@/features/links/LinkedDocuments'
import { describeFailure } from '../entryFailure'
import { BLANK_TITLE, descriptionCount, overMessage, titleCount } from '../limits'
import type { Viewer } from '../viewer'
import { archiveWithUndo } from './ArchiveUndoToast'
import { ConflictPanel } from './ConflictPanel'
import { FieldFoot } from '@/components/ui/CharacterCount'
import { describedBy, isOver } from '@/components/ui/count'
import { LabelsProperty } from './LabelsProperty'
import { PropertyPicker, type PropertyHandle } from './PropertyPicker'
import { SectionBar } from './SectionBar'
import { SyncMarker } from './SyncMarker'
import { TicketId } from './TicketId'
import { Icon } from '@/components/ui/icons/Icon'
import './tickets.css'

type TicketDetailProps = {
    /** Set when the page is drawn as the side panel beside the list: the way
     *  back is then a Close button, not a link to the list. */
    onClose?: () => void
    /** From the URL. May be a temporary id, or one that has since been replaced. */
    id: string
    viewer: Viewer
    /** Force the placeholder, whatever the store says. See TicketList. */
    loading?: boolean
}

// The ticket page at /tickets/:id.
//
// A ticket created offline is opened under a temporary id. When the server
// answers, the store renames the row in place and remembers old -> new, so
// `ticketById` keeps returning the SAME row for either id: nothing here
// re-mounts, a field being typed in keeps its focus and its text, and the only
// visible change is the address bar, which is replaced (not pushed) below.
//
// While the first load is on its way (or `loading` says so) it draws the form's
// own shape - a label over a field, in the same places - instead of "not
// found": a ticket that has not arrived yet is not a ticket that is missing.
export function TicketDetail(props: TicketDetailProps) {
    const ticket = createMemo(() => ticketById(props.id))
    const busy = () => props.loading || isLoading()

    // What the last resolved conflict did, said in a polite status region that
    // lives here rather than in the editor: the editor is gone by the time a
    // discarded ticket is, and is reused when the page moves on to the copy.
    const [notice, setNotice] = createSignal('')
    let noticeEl: HTMLDivElement | undefined
    const announce: Announce = (text, options) => {
        setNotice(text)
        // Focus follows the news when the thing that had it is gone.
        if (options?.focus) noticeEl?.focus()
    }

    // A temporary id in the address is swapped for the real one by `useRekeyRoute`
    // (routes/rekey.ts), the same rule for every kind of row.

    return (
        <section class="tickets ticket" aria-busy={busy() ? 'true' : undefined}>
            <Show
                when={props.onClose}
                fallback={
                    <p class="t-meta">
                        <a class="icon-text" href="/tickets" aria-label="← Tickets">
                            <Icon name="chevron-left" size={16} />
                            Tickets
                        </a>
                    </p>
                }
            >
                {(close) => (
                    <p class="t-meta ticket__bar">
                        <a href={`/tickets/${props.id}`}>Open as a page</a>
                        <Button variant="ghost" size="sm" onClick={() => close()()}>
                            Close
                        </Button>
                    </p>
                )}
            </Show>
            <div
                ref={(el) => {
                    noticeEl = el
                }}
                class="ticket__notice t-body"
                aria-live="polite"
                aria-atomic="true"
                tabindex="-1"
            >
                {notice()}
            </div>
            <Switch
                fallback={
                    <>
                        <h1 class="t-screen-title">Ticket not found</h1>
                        <p class="t-body">
                            It may have been archived, or the address may be wrong.
                        </p>
                    </>
                }
            >
                <Match when={busy()}>
                    <LoadingTicket />
                </Match>
                <Match when={ticket()}>
                    {(found) => (
                        <TicketEditor
                            ticket={found()}
                            routeId={props.id}
                            viewer={props.viewer}
                            announce={announce}
                            panel={props.onClose !== undefined}
                        />
                    )}
                </Match>
            </Switch>
        </section>
    )
}

// The editor's shape, block for block: the same `.ticket__form` and
// `.ticket__layout` (title, properties, body), with a box where each control
// is. The heights are the real controls', so nothing moves when the ticket lands.
function LoadingTicket() {
    return (
        <>
            {/* The one announcement, outside the hidden placeholder. */}
            <p class="visually-hidden" role="status">
                Loading ticket…
            </p>
            <div class="ticket__form" aria-hidden="true">
                <div class="ticket__sections" />
                <div class="ticket__status-line" />
                <div class="ticket__layout">
                    <div class="ticket__head">
                        <SkeletonBox shape="control" height="38px" />
                    </div>
                    <div class="ticket__props">
                        <SkeletonBox shape="control" width="132px" height="32px" />
                        <SkeletonBox shape="control" width="120px" height="32px" />
                        <SkeletonBox shape="control" width="96px" height="32px" />
                        <SkeletonBox shape="control" width="108px" height="32px" />
                    </div>
                    <div class="ticket__body">
                        <SkeletonBox shape="control" height="224px" />
                        <div class="links">
                            <span class="ticket__skeleton-line">
                                <SkeletonLine width="10ch" height="16px" />
                            </span>
                            <span class="ticket__skeleton-line">
                                <SkeletonLine width="24ch" height="14px" />
                            </span>
                            <div class="links__actions">
                                <SkeletonBox shape="control" width="132px" height="40px" />
                                <SkeletonBox shape="control" width="120px" height="40px" />
                            </div>
                        </div>
                        <div class="attachments">
                            <span class="ticket__skeleton-line">
                                <SkeletonLine width="12ch" height="16px" />
                            </span>
                            <span class="ticket__skeleton-line">
                                <SkeletonLine width="16ch" height="14px" />
                            </span>
                            <div class="attachments__actions">
                                <SkeletonBox shape="control" width="120px" height="40px" />
                            </div>
                        </div>
                        <div class="comments">
                            <span class="ticket__skeleton-line">
                                <SkeletonLine width="12ch" height="16px" />
                            </span>
                            <span class="ticket__skeleton-line">
                                <SkeletonLine width="20ch" height="14px" />
                            </span>
                        </div>
                        <div class="activity">
                            <span class="ticket__skeleton-line">
                                <SkeletonLine width="8ch" height="16px" />
                            </span>
                        </div>
                    </div>
                </div>
                <div class="t-meta ticket__hint ticket__skeleton-line">
                    <SkeletonLine width="28ch" height="11px" />
                </div>
                <div class="ticket__danger">
                    <SkeletonBox shape="control" width="119px" height="31.5px" />
                </div>
            </div>
        </>
    )
}

// About a second of quiet after the last keystroke.
const TICKET_AUTOSAVE_DELAY = 1000

type Announce = (text: string, options?: { focus?: boolean }) => void

type TicketEditorProps = {
    ticket: Ticket
    /** The id from the URL: it outlives the row (which the store may drop under
     *  the page), so what must keep reading an id after that reads this. */
    routeId: string
    viewer: Viewer
    announce: Announce
    /** Shown as the side panel beside the list: it scrolls on its own, so it has no section bar. */
    panel: boolean
}

// HOW IT SAVES: there is no Save button. Title and description save about a
// second after the typing stops, when focus leaves the field (the title also on
// Enter), when the page is left and when the tab is closed or reloaded; status and assignee save the
// moment they change. Every save is a write to the local store, so it never
// waits and never fails here - what the server makes of it shows in the marker.
//
// WHEN THE SERVER REFUSES IT (422, 403, 404 ...): the entry is parked as
// `failed` and this page says so, at the field when the server named one. The
// text on screen is still the user's - the row is the server's copy with their
// entry replayed on top - and editing a field and leaving it folds the new
// value into that same entry and sends it again (the engine's `updateTicket`
// does that for a failed head), so there is nothing here to "reopen".
//
// WHEN SOMEONE ELSE GOT THERE FIRST (409): the entry is parked as `conflict`
// and the ConflictPanel asks which version stands. Until it is answered the
// fields are read-only - more edits would only pile onto a version that may be
// set aside - and an archive that collided keeps the ticket on screen, locked,
// for the same reason.
function TicketEditor(props: TicketEditorProps) {
    const navigate = useNavigate()
    const [confirmingArchive, setConfirmingArchive] = createSignal(false)
    // The epic, sprint or milestone being made from this page (LAM-105): made
    // here, it is given to this ticket in the same step.
    const [makingParent, setMakingParent] = createSignal<Kind | null>(null)
    // The team's people for the picker (ADR 0009); everyone's names for the rest of the page.
    onSettled(() => {
        void ensureMembers()
        const team = teamId()
        if (team) void ensureTeamMembers(team)
    })

    const id = () => props.ticket.id
    const statuses = createMemo(() => statusesForProject(props.ticket.project_id))

    let titleEl: HTMLTextAreaElement | undefined
    function growTitle() {
        if (!titleEl) return
        titleEl.style.height = 'auto'
        titleEl.style.height = `${titleEl.scrollHeight}px`
    }
    let status: PropertyHandle | undefined
    const titleId = createUniqueId()

    // Typing saves ~1 s after the last keystroke, and again on blur, on leaving
    // the page and on closing the tab. `context.base` is the ticket's version when
    // the edit began; it is the write's If-Match, so a change someone else made
    // meanwhile is a conflict (the panel) and not silently overwritten.
    const title = createAutosave(
        () => props.ticket.title,
        (value, context) => updateTicket(context.key ?? props.routeId, { title: value.trim() }, { base: context.base, was: { title: context.from } }),
        {
            delay: TICKET_AUTOSAVE_DELAY,
            base: () => props.ticket.version,
            key: () => props.routeId,
            same: (a, b) => resolveTicketId(a) === resolveTicketId(b),
            canSave: (value) => value.trim() !== '' && !overMessage('Title', titleCount(value)),
        },
    )
    const description = createAutosave(
        () => props.ticket.description,
        (value, context) => updateTicket(context.key ?? props.routeId, { description: value }, { base: context.base, was: { description: context.from } }),
        {
            delay: TICKET_AUTOSAVE_DELAY,
            base: () => props.ticket.version,
            key: () => props.routeId,
            same: (a, b) => resolveTicketId(a) === resolveTicketId(b),
            canSave: (value) => !overMessage('Description', descriptionCount(value)),
        },
    )

    // A title that arrives from elsewhere (a live change, a revert) changes the height too.
    createEffect(
        () => title.value(),
        () => growTitle(),
    )

    // Nothing over its limit, and no blank title, is ever queued. The text
    // stays in the field with the reason beside it - the same place a refusal
    // from the server puts it, so there is one place to look. The server's own
    // 422 is still the authority and still lands on the field (`refused`).
    const [blankTried, setBlankTried] = createSignal(false)
    const titleOver = () => overMessage('Title', titleCount(title.value()))
    const descriptionOver = () => overMessage('Description', descriptionCount(description.value()))
    const titleError = () =>
        titleOver() ??
        (blankTried() && title.value().trim() === '' ? BLANK_TITLE : undefined) ??
        refused()?.fields.title
    const descriptionError = () => descriptionOver() ?? refused()?.fields.description

    // A ticket with no title is a row nobody can find again, so a blank one is
    // never saved - not while typing, not on blur.
    function commitTitle() {
        if (title.value().trim() === '') {
            setBlankTried(true)
            return
        }
        void title.flush()
    }

    function commitDescription() {
        void description.flush()
    }

    const statusOptions = () => {
        const options = statuses().map((status) => ({ value: status.id, label: status.name }))
        // A status this team no longer has is still the ticket's until someone
        // changes it; without its own option the select would show a lie.
        const current = props.ticket.status_id
        if (current && !options.some((option) => option.value === current)) {
            options.push({ value: current, label: 'Unknown status' })
        }
        return options
    }

    // A parent, sprint or milestone that is no longer in the list is still the
    // ticket's until someone changes it, so it keeps an option of its own (as a
    // status does); "None" is the empty value (the picker adds it) and never an error.
    function pickerOptions<T extends { id: string; name: string }>(known: T[], current: string[], unknown: string) {
        const options = known.map((item) => ({ value: item.id, label: item.name }))
        for (const id of current) {
            if (!options.some((option) => option.value === id)) options.push({ value: id, label: unknown })
        }
        return options
    }
    const project = () => props.ticket.project_id
    const epicOptions = () => pickerOptions(epicsForProject(project()), props.ticket.epic_id ? [props.ticket.epic_id] : [], 'Unknown epic')
    const milestoneOptions = () =>
        pickerOptions(milestonesForProject(project()), props.ticket.milestone_id ? [props.ticket.milestone_id] : [], 'Unknown milestone')
    const sprintOptions = () => pickerOptions(sprintsForProject(project()), props.ticket.sprint_ids.slice(0, 1), 'Unknown sprint')
    // A ticket can be in several sprints (added from more than one sprint page).
    // The picker shows and changes the first; the others are named under it and
    // kept when it changes (LKIT-55).
    function withFirstSprint(value: string): string[] {
        const rest = props.ticket.sprint_ids.slice(1).filter((sprintId) => sprintId !== value)
        return value ? [value, ...rest] : rest
    }
    const otherSprints = () => {
        const others = props.ticket.sprint_ids.slice(1)
        if (others.length === 0) return undefined
        const names = others.map((sprintId) => sprintsForProject(project()).find((sprint) => sprint.id === sprintId)?.name ?? 'Unknown sprint')
        return `Also in ${names.length < 2 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`}`
    }
    const teamId = () => sync.projects.find((candidate) => candidate.id === project())?.team_id ?? ''
    // Two boxes ticked in quick succession must both count: the second is
    // worked out from the first even though the store has not shown it yet.
    const [labelDraft, setLabelDraft] = createSignal<string[] | null>(null)
    const labelIds = () => labelDraft() ?? props.ticket.label_ids
    async function toggleLabel(labelId: string, on: boolean) {
        const next = labelIds().filter((other) => other !== labelId)
        if (on) next.push(labelId)
        next.sort()
        setLabelDraft(next)
        await updateTicket(id(), { label_ids: next })
        // Unless another tick has come in meanwhile.
        if (labelDraft() === next) setLabelDraft(null)
    }

    // The refusal, if the head of this ticket's queue is one. Read through the
    // store so it appears and goes as the engine parks and unparks the entry.
    const refused = createMemo(() => {
        const head = ticketHead(id())
        return head?.state === 'failed' && head.error
            ? {
                  entryId: head.id,
                  // What was sent, for a refusal that cannot say which field.
                  ...describeFailure(head.error, head.kind === 'archive' ? undefined : head.payload),
              }
            : null
    })

    // The parked change that collided with someone else's, if the head of the
    // queue is one: just enough of it for the panel and the actions.
    const conflicted = createMemo(() => {
        const head = ticketHead(id())
        return head?.state === 'conflict' && head.conflict
            ? {
                  entryId: head.id,
                  kind: head.kind === 'archive' ? ('archive' as const) : ('update' as const),
                  conflict: head.conflict,
                  clashing: head.clashing,
              }
            : null
    })
    // Read-only: a collision to decide, or an archive that did not go through.
    const locked = () => conflicted() !== null || archiveOnHold(id()) || !can('ticket:write')

    function focusTitle() {
        titleEl?.focus()
    }

    // `S` and `E` (LAM-124). `S` opens the status list, with focus in its
    // search box (arrow keys and Enter pick); `E` puts the cursor in the title.
    // Not offered while the ticket is read-only.
    useScope('ticket')
    useShortcut('ticket.status', () => status?.open(), () => !locked())
    useShortcut(
        'ticket.edit',
        () => {
            titleEl?.focus()
            titleEl?.select()
        },
        () => !locked(),
    )

    async function keepTheirs() {
        const found = conflicted()
        if (!found) return
        const { kept } = await keepTheirsOf(found.entryId)
        if (found.conflict.code === 'ticket_archived') {
            // The ticket is gone for good, and so is this form.
            props.announce(
                "Discarded your change. The ticket was archived, so it's no longer in your list.",
                { focus: true },
            )
        } else {
            props.announce(
                kept
                    ? 'Kept their version where you both changed it. Your other changes are being saved.'
                    : 'Kept their version. Your change was discarded.',
            )
            focusTitle()
        }
    }

    // "Use mine" is sent, and may collide again; the panel then simply shows
    // the new situation. `waitingFor` is the entry whose answer we are waiting
    // to hear, so the page can say what became of it.
    let waitingFor: number | null = null
    async function useMine() {
        const found = conflicted()
        if (!found) return
        if (found.kind === 'archive') {
            // As archiving does: leave first, the row is about to disappear.
            navigate('/tickets')
            await retry(found.entryId)
            return
        }
        waitingFor = found.entryId
        props.announce('Sending your version.')
        await retry(found.entryId)
    }

    createEffect(
        () => {
            const head = ticketHead(id())
            return head ? `${head.id}:${head.state}:${head.conflict?.changed_at ?? ''}` : 'none'
        },
        () => {
            if (waitingFor === null) return
            // Everything below reads the store, and none of it should re-run
            // this: the compute half above is what says when.
            untrack(() => {
                const head = ticketHead(id())
                if (head?.id === waitingFor) {
                    if (head.state === 'conflict') {
                        waitingFor = null
                        props.announce(
                            "That didn't go through: the ticket changed again. Your version still hasn't been saved.",
                        )
                    } else if (head.state !== 'pending') {
                        // Refused or signed out: those have their own words.
                        waitingFor = null
                    }
                    return
                }
                waitingFor = null
                props.announce('Saved. Your version replaced theirs.')
                focusTitle()
            })
        },
    )

    async function keepMineAsNew() {
        const found = conflicted()
        if (!found) return
        const copy = await keepAsNew(found.entryId)
        if (!copy) return
        navigate(`/tickets/${copy}`)
        props.announce(
            found.conflict.code === 'ticket_archived'
                ? 'Saved your version as a new ticket. The original stays archived.'
                : 'Saved your version as a new ticket. The original is back to their version.',
            { focus: true },
        )
    }

    // The members of the ticket's team (LAM-128, ADR 0009: an assignee must be in it), the
    // viewer marked as "you". The viewer and the current assignee are listed even before the
    // list answers (or if the assignee is no longer someone this account can see), so the
    // select never shows a value it has no option for.
    const assigneeOptions = createMemo(() => {
        const me = props.viewer.accountId
        const current = props.ticket.assignee_id
        const people = new Map<string, string>([[me, `${props.viewer.displayName} (you)`]])
        const team = teamId()
        for (const m of team ? teamMembers(team) : []) if (m.account_id !== me) people.set(m.account_id, m.display_name)
        if (current !== null && !people.has(current)) people.set(current, memberName(current) ?? 'Someone else')
        return [...people].map(([value, label]) => ({ value, label }))
    })

    function archive() {
        // Leave first: the row disappears the moment it is archived, and this
        // page would show "not found" for a frame on the way out.
        const archiving = { ...props.ticket }
        setConfirmingArchive(false)
        navigate('/tickets')
        void archiveWithUndo(archiving)
    }

    return (
        <form
            class="ticket__form"
            onSubmit={(event) => {
                // Enter in the title: save it, do not reload the page.
                event.preventDefault()
                commitTitle()
            }}
        >
            <Show when={!props.panel}>
                <SectionBar ticketId={props.routeId} title={() => titleEl} />
            </Show>

            <div id="ticket-details" class="ticket__status-line" role="status">
                <SyncMarker state={ticketSyncState(id())} withText />
            </div>

            <Show when={refused()}>
                {(failure) => (
                    <div class="ticket__failure" role="alert">
                        <Show
                            when={failure().fieldShaped}
                            fallback={<p class="t-body">{failure().form}</p>}
                        >
                            <p class="t-body">
                                The server didn't accept this change. Fix the marked field and
                                it will send again.
                            </p>
                            <Show when={failure().form}>
                                <p class="t-meta">{failure().form}</p>
                            </Show>
                        </Show>
                        <div>
                            <Button variant="secondary" onClick={() => void discard(failure().entryId)}>
                                Discard my change
                            </Button>
                        </div>
                    </div>
                )}
            </Show>

            <Show when={conflicted()}>
                {(found) => (
                    <ConflictPanel
                        kind={found().kind}
                        conflict={found().conflict}
                        only={found().clashing}
                        mine={props.ticket}
                        statuses={statuses()}
                        viewer={props.viewer}
                        onKeepTheirs={keepTheirs}
                        onUseMine={useMine}
                        onKeepAsNew={keepMineAsNew}
                    />
                )}
            </Show>

            <div class="ticket__layout">
                <div class="ticket__head">
                    {/* The page's heading, for screen readers: on screen the title is the box
                        below. In the side panel the list's h1 is the page's (LFW-119). */}
                    <Show when={!props.panel}>
                        <h1 class="visually-hidden">{props.ticket.title}</h1>
                    </Show>
                    <TicketId ticket={props.ticket} page />
                    {/* A textarea that grows with its text, so a long title wraps instead of
                        scrolling sideways. Enter saves (and never adds a line), so the stored
                        title stays one line; Escape drops what was typed since the last save. */}
                    <textarea
                        ref={(el) => {
                            titleEl = el
                            growTitle()
                            // The width changes (a turned phone, a drawer): wrap again.
                            if (typeof ResizeObserver === 'undefined') return
                            let width = el.clientWidth
                            const watch = new ResizeObserver(() => {
                                if (el.clientWidth === width) return
                                width = el.clientWidth
                                growTitle()
                            })
                            watch.observe(el)
                            onCleanup(() => watch.disconnect())
                        }}
                        class="ticket__title"
                        rows="1"
                        aria-label="Title"
                        placeholder="Untitled"
                        readonly={locked()}
                        value={title.value()}
                        aria-invalid={titleError() || isOver(titleCount(title.value())) ? 'true' : undefined}
                        aria-describedby={describedBy({ error: titleError(), count: titleCount(title.value()) }, `${titleId}-error`, `${titleId}-count`)}
                        onInput={(event) => {
                            setBlankTried(false)
                            // A pasted line break becomes a space.
                            const text = event.currentTarget.value
                            const one = text.replace(/\s*\n+\s*/g, ' ')
                            if (one !== text) event.currentTarget.value = one
                            title.input(one)
                            growTitle()
                        }}
                        onKeyDown={(event) => {
                            if (event.isComposing) return
                            if (event.key === 'Enter') {
                                event.preventDefault()
                                commitTitle()
                            } else if (event.key === 'Escape' && title.dirty()) {
                                event.preventDefault()
                                title.reset()
                                setBlankTried(false)
                            }
                        }}
                        onBlur={commitTitle}
                    />
                    <FieldFoot errorId={`${titleId}-error`} countId={`${titleId}-count`} error={titleError()} count={titleCount(title.value())} />
                </div>

                <div class="ticket__props" role="group" aria-label="Properties">
                    <PropertyPicker
                        label="Status"
                        value={props.ticket.status_id ?? ''}
                        noneLabel="No status"
                        options={statusOptions()}
                        disabled={locked()}
                        register={(handle) => {
                            status = handle
                        }}
                        onChange={(value) => void updateTicket(id(), { status_id: value || null })}
                        error={refused()?.fields.status}
                    />
                    <PropertyPicker
                        label="Assignee"
                        value={props.ticket.assignee_id ?? ''}
                        noneLabel="Unassigned"
                        options={assigneeOptions()}
                        disabled={locked()}
                        onChange={(value) => void updateTicket(id(), { assignee_id: value || null })}
                        error={refused()?.fields.assignee}
                    />
                    <PropertyPicker
                        label="Epic"
                        value={props.ticket.epic_id ?? ''}
                        noneLabel="None"
                        options={epicOptions()}
                        disabled={locked()}
                        create={{ label: 'Create new epic…', onCreate: () => setMakingParent('epic') }}
                        onChange={(value) => void updateTicket(id(), { epic_id: value || null })}
                        error={refused()?.fields.epic}
                    />
                    <PropertyPicker
                        label="Sprint"
                        value={props.ticket.sprint_ids[0] ?? ''}
                        noneLabel="None"
                        options={sprintOptions()}
                        disabled={locked()}
                        create={{ label: 'Create new sprint…', onCreate: () => setMakingParent('sprint') }}
                        note={otherSprints()}
                        onChange={(value) => void updateTicket(id(), { sprint_ids: withFirstSprint(value) })}
                    />
                    <PropertyPicker
                        label="Milestone"
                        value={props.ticket.milestone_id ?? ''}
                        noneLabel="None"
                        options={milestoneOptions()}
                        disabled={locked()}
                        create={{ label: 'Create new milestone…', onCreate: () => setMakingParent('milestone') }}
                        onChange={(value) => void updateTicket(id(), { milestone_id: value || null })}
                        error={refused()?.fields.milestone}
                    />
                    <LabelsProperty
                        projectId={project()}
                        teamId={teamId()}
                        ids={labelIds()}
                        disabled={locked()}
                        error={refused()?.fields.labels}
                        onToggle={(labelId, on) => void toggleLabel(labelId, on)}
                    />
                </div>

                <div class="ticket__body">
                    <MarkdownEditor
                        label="Description"
                        labelHidden
                        placeholder="Write, or type Markdown: # for a heading, - for a list…"
                        images={imageUploader(() => ({ ticketId: props.routeId }))}
                        readOnly={locked()}
                        value={description.value()}
                        onChange={(markdown) => {
                            if (!locked()) description.input(markdown)
                        }}
                        onBlur={commitDescription}
                        count={descriptionCount(description.value())}
                        error={descriptionError()}
                    />

                    <Show when={makingParent()}>
                        {(kind) => (
                            <NewHierarchyDialog
                                kind={kind()}
                                projectId={project()}
                                fixed
                                onCreated={(row) => {
                                    if (kind() === 'epic') void updateTicket(id(), { epic_id: row.id })
                                    else if (kind() === 'milestone') void updateTicket(id(), { milestone_id: row.id })
                                    // The Sprint picker shows one value, so the new sprint replaces that one:
                                    // appending would leave the picker showing the old sprint.
                                    else void updateTicket(id(), { sprint_ids: withFirstSprint(row.id) })
                                }}
                                onClose={() => setMakingParent(null)}
                            />
                        )}
                    </Show>

                    <LinkedDocuments ticketId={props.routeId} projectId={project()} disabled={locked()} />

                    <AttachmentList parent={{ ticketId: props.routeId }} disabled={locked()} />

                    <CommentThread parent={{ ticketId: props.routeId }} accountId={props.viewer.accountId} disabled={locked()} />

                    <ActivityFeed entityType="ticket" entityId={props.routeId} accountId={props.viewer.accountId} />
                </div>
            </div>

            <p class="t-meta ticket__hint">
                {!can('ticket:write')
                    ? "You don't have permission to edit tickets."
                    : locked() && !conflicted()
                    ? 'Editing is paused until you deal with the archive that did not go through.'
                    : 'Changes are saved as you make them.'}
            </p>

            <div class="ticket__danger">
                <Button
                    variant="danger"
                    disabled={locked()}
                    disabledReason={denial('ticket:write', 'archive tickets')}
                    onClick={() => setConfirmingArchive(true)}
                >
                    Archive ticket
                </Button>
            </div>

            <Show when={confirmingArchive()}>
                <Modal
                    title={`Archive “${props.ticket.title || 'Untitled'}”?`}
                    consequence="It leaves the list for everyone. Its comments are kept."
                    confirm="Archive"
                    destructive
                    onConfirm={archive}
                    onCancel={() => setConfirmingArchive(false)}
                />
            </Show>
        </form>
    )
}
