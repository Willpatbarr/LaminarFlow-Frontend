import { useLocation, useNavigate } from '@solidjs/router'
import type { JSX } from '@solidjs/web'
import { createEffect, createMemo, createSignal, createUniqueId, For, Match, onCleanup, Show, Switch, untrack } from 'solid-js'

import { can, denial } from '@/features/auth'
import { Button } from '@/components/ui/Button'
import { Banner } from '@/components/ui/Banner'
import { FieldFoot } from '@/components/ui/CharacterCount'
import { Popover } from '@/components/ui/Popover'
import { Select } from '@/components/ui/Select'
import { SkeletonBox } from '@/components/ui/Skeleton'
import { useNarrowScreen } from '@/components/ui/useNarrowScreen'
import { getAspectType, listAspectTypes, type AspectField, type AspectType } from '@/features/aspects/api'
import { ProjectPicker } from '@/features/context/ProjectPicker'
import { AspectSummary } from '@/features/aspects/components/AspectSummary'
import { bodyForConversion, createAspectTypeFeed, orderedFields } from '@/features/aspects/fields'
import {
    discard,
    documentArchiveOnHold,
    documentById,
    documentHead,
    documentSyncState,
    isLoading,
    keepAsNew,
    resolveId,
    retry,
    sync,
    updateDocument,
    foldersForProject,
    type Doc,
} from '@/sync'
import type { EntryError } from '@/sync'

import { ActivityFeed } from '@/features/activity/ActivityFeed'
import { AttachmentList } from '@/features/attachments/AttachmentList'
import { imageUploader } from '@/features/attachments/upload'
import { CommentThread } from '@/features/comments/CommentThread'
import { LinkedTickets } from '@/features/links/LinkedTickets'
import { decidedRequestsFor, openRequestsFor } from '@/features/review/feed'
import { OpenRequestsCount, ReviewPanel } from '@/features/review/ReviewPanel'
import { offerTicketLink } from '@/features/links/mentionOffer'
import { notifyMadeAspect, registerFieldSave } from './MadeAspectToast'
import { notifyReviewRequested } from '@/features/review/ReviewRequestedToast'
import { ReviewableField, type ReviewContext } from '@/features/review/ReviewableField'
import { oneLine } from '@/features/tickets/limits'

import { createAutosave } from '../autosave'
import { CONTENT_KEY, TITLE_MAX } from '../content'
import { createReviewTarget } from '../reviewTarget'
import { destinations, TOP_LEVEL } from '../folderTree'
import { archiveDocumentWithUndo } from './ArchivedDocumentToast'
import { DocumentConflictPanel } from './DocumentConflictPanel'
import { moveDocument } from './FolderTree'
import { PageLayout, PageRail } from '@/components/ui/PageLayout'
import { Icon } from '@/components/ui/icons/Icon'
import './documents.css'

type DocumentDetailProps = {
    /** From the URL. May be a temporary id, or one that has since been replaced. */
    id: string
    /** The signed-in account's id: comments are theirs to edit and delete. */
    accountId: string
    /** Force the placeholder, whatever the store says. */
    loading?: boolean
}

// The document page at /documents/:id, modelled on the ticket page: the id
// follows the URL, a document made offline is opened under a temporary id and
// the page keeps working (and the address is replaced) when the server answers.
export function DocumentDetail(props: DocumentDetailProps) {
    const navigate = useNavigate()
    const doc = createMemo(() => documentById(props.id))
    const busy = () => props.loading || isLoading()

    const [notice, setNotice] = createSignal('')

    createEffect(
        () => resolveId(props.id),
        (resolved) => {
            if (resolved !== untrack(() => props.id)) navigate(`/documents/${resolved}`, { replace: true })
        },
    )

    return (
        <PageLayout
            size="reading"
            title={
                <p class="t-meta">
                    <a class="icon-text" href="/documents" aria-label="← Documents">
                        <Icon name="chevron-left" size={16} />
                        Documents
                    </a>
                </p>
            }
        >
          <section class="document" aria-busy={busy() ? 'true' : undefined}>
            <div class="document__notice t-body" aria-live="polite" aria-atomic="true">
                {notice()}
            </div>
            <Switch
                fallback={
                    <>
                        <h1 class="t-screen-title">Document not found</h1>
                        <p class="t-body">It may have been archived, or the address may be wrong.</p>
                    </>
                }
            >
                <Match when={busy()}>
                    <p class="visually-hidden" role="status">
                        Loading document…
                    </p>
                    <div aria-hidden="true" class="document">
                        <SkeletonBox shape="control" height="44px" />
                        <SkeletonBox shape="control" height="260px" />
                    </div>
                </Match>
                <Match when={doc()}>
                    {(found) => <DocumentEditor doc={found()} routeId={props.id} accountId={props.accountId} announce={setNotice} />}
                </Match>
            </Switch>
          </section>
        </PageLayout>
    )
}

type DocumentEditorProps = {
    doc: Doc
    /** The id from the URL: it outlives the row, which the store may drop under the page. */
    routeId: string
    accountId: string
    announce: (text: string) => void
}

// A new document's temporary id and its real id are the same row, so a draft
// typed under one is not dropped when the server's id replaces it (LAM-169).
const sameRow = (a: string, b: string) => resolveId(a) === resolveId(b)

function refusal(error: EntryError): string {
    const detail = error.errors.map((e) => e.message).filter(Boolean)
    return detail.length > 0
        ? `The server didn't accept this change: ${detail.join('; ')}.`
        : "The server didn't accept this change."
}

// HOW IT SAVES: there is no Save button. Typing is saved to the local store a
// moment after it stops (and the moment focus leaves the field, and when the
// page is left), and the store sends it through the outbox. The line above the
// title says where it has got to.
function DocumentEditor(props: DocumentEditorProps) {
    const navigate = useNavigate()
    const id = () => props.doc.id
    // A note just made (New note, LFW-2) opens with its title ready to type.
    const location = useLocation<{ focusTitle?: boolean } | undefined>()
    const focusTitle = untrack(() => location.state?.focusTitle === true)

    const title = createAutosave(
        () => props.doc.title,
        (value, context) => updateDocument(id(), { title: value.trim() }, { base: context.base, was: { title: context.from } }),
        { base: () => props.doc.version, key: id, same: sameRow },
    )
    const content = createAutosave(
        () => props.doc.body[CONTENT_KEY] ?? '',
        // The body is replaced whole, so everything else in it goes back too.
        (value, context) =>
            updateDocument(
                id(),
                { body: { ...documentById(id())?.body, [CONTENT_KEY]: value } },
                { base: context.base, was: { body: { [CONTENT_KEY]: context.from } } },
            ),
        { base: () => props.doc.version, key: id, same: sameRow },
    )

    const isAspect = () => props.doc.type === 'aspect'
    // Whose people may review it (ADR 0009): its project's team, else its own team, else none.
    const docTeamId = () =>
        (props.doc.project_id ? sync.projects.find((project) => project.id === props.doc.project_id)?.team_id : undefined) ??
        props.doc.team_id ??
        null
    // Taken out of its project, a document keeps the project's team on the server; until the
    // server's answer lands the local row names neither, so the picker keeps the last one known.
    let knownTeamId: string | null = null
    const shownTeamId = () => {
        const team = docTeamId()
        if (team) knownTeamId = team
        return team ?? knownTeamId
    }
    // The type is not a synced entity, so it is asked for: on opening, when the
    // document changes (a sync landed), when the tab is shown again, and on a timer.
    const feed = createAspectTypeFeed(
        () => (isAspect() ? props.doc.aspect_type_id : null),
        () => props.doc.version,
    )
    const fields = () => orderedFields(feed.type())

    const titleError = () =>
        [...title.value().trim()].length > TITLE_MAX
            ? `Title can be at most ${TITLE_MAX} characters.`
            : undefined

    const head = createMemo(() => documentHead(id()))
    const conflicted = createMemo(() => {
        const found = head()
        return found?.state === 'conflict' && found.conflict
            ? { entryId: found.id, kind: found.kind, conflict: found.conflict, clashing: found.clashing }
            : null
    })
    const refused = createMemo(() => {
        const found = head()
        return found?.state === 'failed' && found.error ? { entryId: found.id, message: refusal(found.error) } : null
    })
    const locked = () => conflicted() !== null || documentArchiveOnHold(id()) || !can('ticket:write')

    // Typed in any aspect field and not yet saved.
    const [fieldDrafts, setFieldDrafts] = createSignal(0)
    // Kept here and not being sent: tried without an answer, or offline, where
    // the engine sends nothing (so `attempts` stays 0) until the browser is back.
    const waiting = () => sync.connection === 'offline' || (head()?.attempts ?? 0) > 0
    const status = () => {
        if (title.dirty() || content.dirty() || fieldDrafts() > 0) return 'Saving…'
        switch (documentSyncState(id())) {
            case 'synced':
                return 'Saved'
            case 'pending':
                return waiting()
                    ? 'Saved on this device. Not synced yet: will retry'
                    : 'Saving…'
            case 'unauthorized':
                return 'Saved on this device. Not synced: sign in again'
            case 'failed':
                return 'Not synced: the server refused this change'
            case 'conflict':
                return 'Needs a decision: someone else changed this document'
        }
    }

    const tone = () => {
        if (title.dirty() || content.dirty() || fieldDrafts() > 0) return 'saving'
        switch (documentSyncState(id())) {
            case 'synced':
                return 'saved'
            case 'pending':
                return waiting() ? 'trouble' : 'saving'
            default:
                return 'trouble'
        }
    }

    // Reviews are asked for from the actions panel, on the text selected in
    // whichever field was last selected in (LAM-150).
    const { target, selectionIn } = createReviewTarget()
    const [reviewProblem, setReviewProblem] = createSignal('')
    createEffect(target, () => {
        setReviewProblem('')
    })
    const narrow = useNarrowScreen()

    // A range is measured against the text the server holds, so a review can be
    // asked for only once everything typed has been saved and sent.
    const synced = () =>
        !title.dirty() && !content.dirty() && fieldDrafts() === 0 && documentSyncState(id()) === 'synced' && !locked()
    const openOn = (fieldId: string | null) => openRequestsFor(props.routeId).filter((r) => (r.field_id ?? null) === fieldId)
    const decidedOn = (fieldId: string | null) => decidedRequestsFor(props.routeId).filter((r) => (r.field_id ?? null) === fieldId)
    const storedText = (fieldId: string | null) => props.doc.body[fieldId ?? CONTENT_KEY] ?? ''

    async function keepTheirs() {
        const found = conflicted()
        if (!found) return
        title.reset()
        content.reset()
        await discard(found.entryId)
        props.announce(
            found.conflict.archived
                ? "Discarded your change. The document was archived, so it's no longer in your list."
                : 'Kept their version. Your change was discarded.',
        )
    }

    async function useMine() {
        const found = conflicted()
        if (!found) return
        if (found.kind === 'archive') {
            // As archiving does: leave first, the row is about to disappear.
            navigate('/documents')
            await retry(found.entryId)
            return
        }
        props.announce('Sending your version.')
        await retry(found.entryId)
        if (documentHead(id())?.state === 'conflict') {
            props.announce("That didn't go through: the document changed again. Your version still hasn't been saved.")
        } else {
            props.announce('Saved. Your version replaced theirs.')
        }
    }

    async function keepMineAsNew() {
        const found = conflicted()
        if (!found) return
        title.reset()
        content.reset()
        const copy = await keepAsNew(found.entryId)
        if (!copy) return
        navigate(`/documents/${copy}`)
        props.announce(
            found.conflict.archived
                ? 'Saved your version as a new document. The original stays archived.'
                : 'Saved your version as a new document. The original is back to their version.',
        )
    }

    // At once, with the Undo toast, as a ticket and a list row do (LKIT-33): no question first.
    function archive() {
        // Leave first: the row disappears the moment it is archived, and this
        // page would show "not found" for a frame on the way out.
        const archiving = id()
        navigate('/documents', { state: { focusHeading: true } })
        void archiveDocumentWithUndo(archiving)
    }

    const titleErrorId = createUniqueId()
    // Lives here, not in the actions Popover, which is unmounted while closed.
    const makeAspect = createMakeAspectState(() => props.doc)

    const actions = () => (
        <DocumentActions
            canRequest={synced()}
            hasSelection={target() !== null}
            problem={reviewProblem()}
            onRequest={() => setReviewProblem(target()?.begin() ?? '')}
        >
            <Show when={!isAspect()}>
                <MakeAspect
                    state={makeAspect}
                    doc={props.doc}
                    disabled={locked()}
                    text={content.value}
                    onMade={async (fields) => {
                        content.reset()
                        notifyMadeAspect({
                            documentId: props.doc.id,
                            fieldId: fields[0].id,
                            fieldLabel: fields[0].label,
                            fields: fields.map((field) => ({ id: field.id, label: field.label })),
                        })
                    }}
                />
            </Show>
            {/* On a narrow screen this sits in a Popover, which closes as the page is left. */}
            <div class="document__action" data-popover-close>
                <Button
                    variant="danger"
                    disabled={locked()}
                    disabledReason={denial('ticket:write', 'archive documents')}
                    onClick={archive}
                >
                    Archive document
                </Button>
            </div>
        </DocumentActions>
    )

    return (
        <div class="document document--page">
            <div class="document__main">
                {/* The page's heading, for screen readers: on screen the title is the box below (LFW-119). */}
                <h1 class="visually-hidden">{props.doc.title.trim() || 'Untitled'}</h1>
                <input
                    ref={(el) => {
                        if (focusTitle) queueMicrotask(() => el.focus())
                    }}
                    class="document__title"
                    aria-label="Document title"
                    readonly={locked()}
                    placeholder="Untitled"
                    value={title.value()}
                    aria-invalid={titleError() ? 'true' : undefined}
                    aria-describedby={titleError() ? titleErrorId : undefined}
                    onInput={(event) => {
                        if (locked()) return
                        // A pasted tab or other control character becomes a space (LFW-121).
                        const text = event.currentTarget.value
                        const one = oneLine(text)
                        if (one !== text) event.currentTarget.value = one
                        title.input(one)
                    }}
                    onBlur={() => {
                        if (!titleError()) void title.flush()
                    }}
                />
                <FieldFoot errorId={titleErrorId} countId={`${titleErrorId}-count`} error={titleError()} />

                <div class="document__meta">
                    {/* Teams first, then projects (LFW-3). Team-wide is offered for the
                        document's own team only: the server keeps a document's team when it
                        leaves its project, so "team-wide in another team" cannot be asked for. */}
                    <ProjectPicker
                        label="Project"
                        value={{ team: shownTeamId(), project: props.doc.project_id, teamWide: props.doc.project_id === null }}
                        disabled={locked()}
                        allow={{ teamWide: (team) => team === shownTeamId() }}
                        onChange={(choice) => {
                            const next = choice.project
                            if (next !== props.doc.project_id) {
                                // Its folder is one of the project it leaves, so it comes out of it.
                                void updateDocument(
                                    id(),
                                    { project_id: next, folder_id: null },
                                    { base: props.doc.version, was: { project_id: props.doc.project_id, folder_id: props.doc.folder_id ?? null } },
                                )
                            }
                        }}
                    />
                    <Show when={props.doc.project_id}>
                        {(projectId) => (
                            <Select
                                label="Folder"
                                value={props.doc.folder_id ?? TOP_LEVEL}
                                disabled={locked()}
                                onChange={(value) => moveDocument(props.doc, value === TOP_LEVEL ? null : value)}
                                options={destinations(foldersForProject(projectId()))}
                            />
                        )}
                    </Show>
                    <Show when={isAspect()}>
                        <span class="document__aspect-name t-meta">Aspect: {feed.type()?.name ?? 'loading its fields…'}</span>
                    </Show>
                    {/* HOW IT SAVES: there is no Save button. Typing is saved to the local store a
                        moment after it stops (and the moment focus leaves the field, and when the
                        page is left), and the store sends it through the outbox. This says where
                        it has got to. */}
                    <div class="document__status t-meta" role="status" data-tone={tone()}>
                        <span class="document__status-dot" aria-hidden="true" />
                        {status()}
                    </div>
                    <Show when={narrow()}>
                        <div class="document__more">
                            <Popover
                                label="Document actions"
                                trigger={(trigger) => (
                                    <button type="button" class="document__more-button button button--secondary button--sm" {...trigger}>
                                        <Icon name="more" size={16} />
                                        Actions
                                    </button>
                                )}
                            >
                                {actions()}
                            </Popover>
                        </div>
                    </Show>
                </div>

                <OpenRequestsCount documentId={props.routeId} />

                <Show when={refused()}>
                    {(failure) => (
                        <div class="document__failure" role="alert">
                            <p class="t-body">{failure().message}</p>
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
                        <DocumentConflictPanel
                            kind={found().kind === 'archive' ? 'archive' : 'update'}
                            conflict={found().conflict}
                            only={found().clashing?.some((f) => f === 'type' || f === 'aspect_type_id') ? undefined : found().clashing}
                            mine={props.doc}
                            fields={isAspect() ? fields() : undefined}
                            onKeepTheirs={keepTheirs}
                            onUseMine={useMine}
                            onKeepAsNew={keepMineAsNew}
                        />
                    )}
                </Show>

                <Show when={isAspect()}>
                    <Show when={feed.missing()}>
                        <Banner hue="rust">This document's aspect type no longer exists.</Banner>
                    </Show>
                    <Show when={feed.problem()}>
                        {(message) => <Banner hue="rust">{message()}</Banner>}
                    </Show>
                    <AspectSummary fields={fields()} body={props.doc.body} />
                    <For each={fields()} keyed={(field) => field.id}>
                        {(field) => (
                            <AspectFieldEditor
                                docId={id()}
                                field={field()}
                                saved={() => props.doc.body[field().id] ?? ''}
                                locked={locked()}
                                onDirty={(dirty) => setFieldDrafts((n) => n + (dirty ? 1 : -1))}
                                onSelection={selectionIn(field().id)}
                                review={{
                                    documentId: props.routeId,
                                    accountId: props.accountId,
                                    teamId: docTeamId(),
                                    canRequest: synced(),
                                    open: openOn(field().id),
                                    decided: decidedOn(field().id),
                                    onAsked: notifyReviewRequested,
                                }}
                            />
                        )}
                    </For>
                </Show>

                <Show when={!isAspect()}>
                    <ReviewableField
                        label="Document text"
                        labelHidden
                        images={imageUploader(() => ({ documentId: props.routeId }))}
                        placeholder="Write, or type Markdown: # for a heading, - for a list…"
                        value={content.value()}
                        readOnly={locked()}
                        onChange={(value) => {
                            if (!locked()) content.input(value)
                        }}
                        onBlur={() => void content.flush()}
                        documentId={props.routeId}
                        onMention={offerTicketLink(props.routeId)}
                        fieldId={null}
                        stored={() => storedText(null)}
                        canRequest={synced()}
                        accountId={props.accountId}
                        teamId={docTeamId()}
                        open={openOn(null)}
                        decided={decidedOn(null)}
                        onAsked={notifyReviewRequested}
                        onSelection={selectionIn(CONTENT_KEY)}
                    />
                </Show>

                <ReviewPanel
                    documentId={props.routeId}
                    accountId={props.accountId}
                    fieldText={storedText}
                    disabled={locked()}
                    onAnnounce={props.announce}
                />

                <LinkedTickets documentId={props.routeId} disabled={locked()} />

                <AttachmentList parent={{ documentId: props.routeId }} disabled={locked()} />

                <CommentThread parent={{ documentId: props.routeId }} accountId={props.accountId} disabled={locked()} />

                <ActivityFeed entityType="document" entityId={props.routeId} accountId={props.accountId} />
            </div>

            <Show when={!narrow()}>
                <PageRail label="Document actions">{actions()}</PageRail>
            </Show>
        </div>
    )
}

type DocumentActionsProps = {
    canRequest: boolean
    hasSelection: boolean
    problem: string
    onRequest: () => void
    /** The rest of the page's controls (making it an Aspect, archiving it). */
    children: JSX.Element
}

// The page's controls, together (LAM-150): in a panel beside the text on a wide
// screen, behind a labelled "⋯ Actions" button on a narrow one. Either way they
// are one click away and never hidden: collapse is fine, hide is not.
function DocumentActions(props: DocumentActionsProps) {
    const hintId = createUniqueId()
    return (
        <div class="document__actions">
            <h2 class="t-meta document__actions-title">Actions</h2>
            <div class="document__action">
                <Button
                    variant="secondary"
                    disabled={!props.hasSelection || !props.canRequest}
                    describedBy={hintId}
                    onClick={props.onRequest}
                >
                    Request review
                </Button>
                <span id={hintId} class="t-meta">
                    {props.problem ||
                        (!props.hasSelection
                            ? 'Select text to request a review on it.'
                            : !props.canRequest
                              ? 'Available once your latest changes are saved.'
                              : 'Asks a teammate to review the selected text.')}
                </span>
            </div>
            {props.children}
        </div>
    )
}

type AspectFieldEditorProps = {
    docId: string
    field: AspectField
    saved: () => string
    locked: boolean
    onDirty: (dirty: boolean) => void
    onSelection: (begin: (() => string) | null) => void
    review: ReviewContext
}

// One field of an aspect: its label above an editor of its own. Saved like the
// text of a normal document, under the field's id. The rest of the body goes
// back with it, so the values of fields the type has since dropped stay stored.
function AspectFieldEditor(props: AspectFieldEditorProps) {
    const value = createAutosave(
        props.saved,
        (markdown, context) =>
            updateDocument(
                props.docId,
                { body: { ...documentById(props.docId)?.body, [props.field.id]: markdown } },
                { base: context.base, was: { body: { [props.field.id]: context.from } } },
            ),
        { base: () => documentById(props.docId)?.version ?? null, key: () => props.docId, same: sameRow },
    )
    // Undo of "Make this an Aspect" saves what is being typed here first (LKIT-56).
    onCleanup(registerFieldSave(() => props.docId, () => value.flush()))
    let wasDirty = false
    createEffect(
        () => value.dirty(),
        (dirty) => {
            if (dirty !== wasDirty) {
                wasDirty = dirty
                props.onDirty(dirty)
            }
        },
    )
    return (
        <ReviewableField
            documentId={props.review.documentId}
            accountId={props.review.accountId}
            teamId={props.review.teamId}
            canRequest={props.review.canRequest}
            open={props.review.open}
            decided={props.review.decided}
            onAsked={props.review.onAsked}
            label={props.field.label}
            images={imageUploader(() => ({ documentId: props.review.documentId }))}
            placeholder="Write, or type Markdown…"
            value={value.value()}
            readOnly={props.locked}
            onChange={(markdown) => {
                if (!props.locked) value.input(markdown)
            }}
            onBlur={() => void value.flush()}
            fieldId={props.field.id}
            onMention={offerTicketLink(props.review.documentId)}
            stored={props.saved}
            onSelection={props.onSelection}
        />
    )
}

type MakeAspectState = ReturnType<typeof createMakeAspectState>

// What "Make this an Aspect" holds: the types on offer and the one picked but not
// yet applied. Kept by the page so that the narrow-screen Popover (mounted only
// while open) shows the choice again when it is reopened.
function createMakeAspectState(doc: () => Doc) {
    const [types, setTypes] = createSignal<AspectType[]>([])
    const [chosen, setChosen] = createSignal('')
    const [error, setError] = createSignal<string | undefined>()
    const [unavailable, setUnavailable] = createSignal(false)

    // The document's own team, else its project's, else every team's.
    const teamIds = () => {
        const own = doc().team_id ?? sync.projects.find((p) => p.id === doc().project_id)?.team_id
        return own ? [own] : sync.teams.map((team) => team.id)
    }

    createEffect(
        () => teamIds().join(','),
        (ids) => {
            void (async () => {
                const found: AspectType[] = []
                let failed = false
                for (const teamId of ids.split(',').filter(Boolean)) {
                    const result = await listAspectTypes(teamId)
                    if (result.ok) found.push(...(result.data.items ?? []))
                    else failed = true
                }
                setTypes(found.toSorted((a, b) => a.name.localeCompare(b.name)))
                setUnavailable(failed)
            })()
        },
    )
    return { types, chosen, setChosen, error, setError, unavailable, teamIds }
}

type MakeAspectProps = {
    state: MakeAspectState
    doc: Doc
    disabled: boolean
    /** What the editor holds now, including words not yet saved. */
    text: () => string
    /** Called with the type's fields in order: the first is where the text went. */
    onMade: (fields: AspectField[]) => Promise<void>
}

// "Make this an Aspect": pick a type, and the document becomes one through the
// outbox like any other edit. The server moves the text into the type's first
// field, and so does the local copy (bodyForConversion), so they agree. Types
// are asked for, not synced, so this needs a connection to list them.
function MakeAspect(props: MakeAspectProps) {
    const { types, chosen, setChosen, error, setError, unavailable, teamIds } = props.state
    const teamName = (id: string) => sync.teams.find((team) => team.id === id)?.name ?? 'Team'
    const [busy, setBusy] = createSignal(false)

    async function make() {
        const typeId = chosen()
        if (!typeId) {
            setError('Choose an aspect type.')
            return
        }
        setBusy(true)
        setError(undefined)
        try {
            // The type as it is now: its first field is where the text goes.
            const fetched = await getAspectType(typeId)
            if (!fetched.ok) {
                setError(fetched.message)
                return
            }
            const body = bodyForConversion(props.text(), fetched.data)
            if (!body) {
                setError('This aspect type has no fields yet. Add a field to it first, then try again.')
                return
            }
            await updateDocument(props.doc.id, { type: 'aspect', aspect_type_id: typeId, body })
            await props.onMade(orderedFields(fetched.data))
        } finally {
            setBusy(false)
        }
    }

    return (
        <Show when={types().length > 0 || unavailable()}>
            <div class="document__aspect">
                <Select
                    label="Aspect type"
                    value={chosen()}
                    onChange={(value) => {
                        setChosen(value)
                        setError(undefined)
                    }}
                    options={[
                        { value: '', label: 'Choose a type…' },
                        ...types().map((item) => ({
                            value: item.id,
                            // Several teams' types at once: say whose each one is.
                            label: teamIds().length > 1 ? `${teamName(item.team_id)} · ${item.name}` : item.name,
                        })),
                    ]}
                    error={error() ?? (unavailable() ? 'Could not load every aspect type. Check the connection.' : undefined)}
                />
                <Button variant="secondary" disabled={props.disabled || busy()} onClick={() => void make()}>
                    Make this an Aspect
                </Button>
            </div>
        </Show>
    )
}
