import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack } from 'solid-js'

import { Button } from '@/components/ui/Button'
import { Checkbox } from '@/components/ui/Checkbox'
import { DisclosureCaret } from '@/components/ui/DisclosureCaret'
import { Icon } from '@/components/ui/icons/Icon'
import { Input } from '@/components/ui/Input'
import { MoveButtons } from '@/components/ui/MoveButtons'
import { Segmented } from '@/components/ui/Segmented'
import { Select } from '@/components/ui/Select'
import { can, denial } from '@/features/auth'
import { RelativeTime } from '@/features/tickets/components/RelativeTime'
import { isTempId, statusesForTeam, type Status } from '@/sync'

import { readLog, readRules, saveRules, type LogEntry, type Mode, type Result, type Rules } from './api'
import {
    editRule,
    moveRule,
    newRule,
    outcomeOf,
    problemOf,
    removeRule,
    repoError,
    sameRules,
    sentenceOf,
    toBody,
    toDrafts,
    triggerLabel,
    whenLabel,
    type RuleDraft,
} from './rules'
import './github.css'

/*
┌─ github ────────────────────────────────────────
│  team settings' "GitHub": which GitHub events move tickets, and what they did
├─ out ───────────────────────────────────────────
│      GithubSection     <GithubSection teamId />
│      GITHUB_MESSAGES   every sentence, for the Mac app to match
*/
// Order is meaning (the first rule that fits acts), so the list is edited here and saved
// whole, against the version it was read at (ADR 0011). Like the board columns beside it,
// it needs a connection and does not go through the outbox.
//
// The events come from the server, with their descriptions: one it learns later can be
// used here without a new client.

export const GITHUB_MESSAGES = {
    heading: 'GitHub',
    help: 'Move tickets automatically when something happens on GitHub. To connect work to a ticket, put its ID in the branch name, the pull request title or the first line of the commit message.',
    loading: 'Loading the GitHub rules…',
    offline: "GitHub rules need a connection. Try again when you're online.",
    server: "Couldn't load the GitHub rules. Try again in a moment.",
    modes: {
        off: 'Off: GitHub never moves a ticket.',
        test: 'Test: tickets stay where they are. Recent activity shows what would have moved.',
        live: 'Live: these rules move tickets.',
    },
    suggested: 'These rules are suggestions based on your statuses. No ticket moves until you save them as Live.',
    order: 'Rules are checked from the top. The first one that fits is used and the rest are skipped.',
    none: 'No rules. GitHub activity moves nothing.',
    unsaved: 'You have changes that are not saved.',
    saved: 'GitHub rules saved.',
    saveOffline: "Not saved: you're offline. Your changes are still here.",
    saveFailed: "Couldn't save the rules. Your changes are still here; try again in a moment.",
    clash: 'Someone else changed these rules. Load theirs to go on; your unsaved changes will be lost.',
    logEmpty: 'Nothing yet. Activity shows here once the server follows your repositories.',
    logFailed: "Couldn't load recent activity.",
} as const

const MODES = [
    { value: 'off', label: 'Off' },
    { value: 'test', label: 'Test' },
    { value: 'live', label: 'Live' },
] as const

const FROM = [
    { value: 'earlier', label: 'Any earlier status' },
    { value: 'listed', label: 'Only statuses I choose' },
    { value: 'any', label: 'Any status, even a later one' },
]

const MAX_RULES = 50

type Loaded = { version: number; mode: Mode; base: RuleDraft[]; triggers: Rules['triggers'] }

export function GithubSection(props: { teamId: string }) {
    const [loaded, setLoaded] = createSignal<Loaded | null>(null)
    const [mode, setMode] = createSignal<Mode>('off')
    const [drafts, setDrafts] = createSignal<RuleDraft[]>([])
    const [problem, setProblem] = createSignal('')
    const [clash, setClash] = createSignal(false)
    const [saving, setSaving] = createSignal(false)
    const [note, setNote] = createSignal('')
    const [dragged, setDragged] = createSignal<string | null>(null)

    let alive = true
    // The team and the read the screen waits for: an older answer is dropped.
    let shownFor = ''
    let latest = 0
    onCleanup(() => {
        alive = false
    })

    const statuses = createMemo(() => statusesForTeam(props.teamId).filter((status) => !isTempId(status.id)))
    const statusIds = () => statuses().map((status) => status.id)
    const dirty = () => {
        const now = loaded()
        return now !== null && (mode() !== now.mode || !sameRules(now.base, drafts()))
    }
    const badRepo = () => drafts().some((rule) => repoError(rule.repo))
    const denied = () => denial('team:write', "change this team's GitHub rules")
    const locked = () => denied() !== undefined || saving()

    function edit(next: RuleDraft[]) {
        setNote('')
        setDrafts(next)
    }

    function show(rules: Rules) {
        const base = toDrafts(rules.rules)
        setProblem('')
        setClash(false)
        setLoaded({ version: rules.version, mode: rules.mode, base, triggers: rules.triggers })
        setMode(rules.mode)
        setDrafts(base)
    }

    async function load(teamId: string) {
        const read = (latest += 1)
        const result = await readRules(teamId)
        if (!alive || read !== latest) return
        if (result.ok) show(result.data)
        // A read that fails behind a list on screen leaves it: Save will say.
        else if (!untrack(loaded)) setProblem(result.reason === 'offline' ? GITHUB_MESSAGES.offline : GITHUB_MESSAGES.server)
    }

    // Read again when the statuses change: the server clears a deleted one from the rules,
    // and suggestions are made from them. Not over edits in progress, whose rules say
    // themselves when a status is gone.
    createEffect(
        () => [props.teamId, statusIds().join()] as const,
        ([teamId]) => {
            const moved = teamId !== shownFor
            shownFor = teamId
            if (moved) {
                setLoaded(null)
                setDrafts([])
                setNote('')
                setProblem('')
                setClash(false)
            }
            if (moved || !untrack(() => dirty() || saving())) void load(teamId)
        },
    )

    async function save() {
        const now = loaded()
        if (!now || locked() || badRepo()) return
        const teamId = shownFor
        setSaving(true)
        setNote('')
        const result = await saveRules(teamId, now.version, mode(), toBody(drafts(), statusIds()))
        if (!alive) return
        setSaving(false)
        if (teamId !== shownFor) return
        if (result.ok) {
            latest += 1 // a read that began before the save is out of date
            show(result.data)
            setNote(GITHUB_MESSAGES.saved)
        } else if (result.reason === 'stale') setClash(true)
        else setNote(result.message ?? (result.reason === 'offline' ? GITHUB_MESSAGES.saveOffline : GITHUB_MESSAGES.saveFailed))
    }

    return (
        <section class="settings__section github" aria-labelledby="github-heading">
            <h2 id="github-heading" class="t-section">
                {GITHUB_MESSAGES.heading}
            </h2>
            <p class="t-meta">{GITHUB_MESSAGES.help}</p>

            <Show when={!loaded()}>
                <Show
                    when={problem()}
                    fallback={
                        <p class="t-meta" role="status">
                            {GITHUB_MESSAGES.loading}
                        </p>
                    }
                >
                    <p class="t-body github__problem" role="alert">
                        {problem()}
                    </p>
                    <div>
                        <Button variant="secondary" onClick={() => void load(shownFor)}>
                            Try again
                        </Button>
                    </div>
                </Show>
            </Show>

            <Show when={loaded()}>
                {(now) => (
                    <>
                        <div class="github__mode" title={denied()}>
                            <Segmented
                                label="GitHub rules mode"
                                items={MODES}
                                value={mode()}
                                onChange={(next) => {
                                    if (locked()) return
                                    setNote('')
                                    setMode(next)
                                }}
                            />
                            <p class="t-body">{GITHUB_MESSAGES.modes[mode()]}</p>
                        </div>
                        <Show when={now().version === 0}>
                            <p class="t-body">{GITHUB_MESSAGES.suggested}</p>
                        </Show>
                        <p class="t-meta">{drafts().length === 0 ? GITHUB_MESSAGES.none : GITHUB_MESSAGES.order}</p>

                        <ol class="github__rules" aria-label="GitHub rules">
                            <For each={drafts()} keyed={(rule) => rule.key}>
                                {(rule, index) => (
                                    <RuleRow
                                        rule={rule()}
                                        index={index()}
                                        last={index() === drafts().length - 1}
                                        statuses={statuses()}
                                        triggers={now().triggers}
                                        locked={locked()}
                                        denied={denied()}
                                        dragging={dragged() === rule().key}
                                        onDragStart={() => setDragged(rule().key)}
                                        onDragEnd={() => setDragged(null)}
                                        onDrop={() => {
                                            const key = dragged()
                                            setDragged(null)
                                            if (key && !locked()) edit(moveRule(drafts(), key, index()))
                                        }}
                                        onEdit={(change) => edit(editRule(drafts(), rule().key, change))}
                                        onMove={(by) => !locked() && edit(moveRule(drafts(), rule().key, index() + by))}
                                        onDelete={() => !locked() && edit(removeRule(drafts(), rule().key))}
                                    />
                                )}
                            </For>
                        </ol>

                        <div>
                            <Button
                                variant="secondary"
                                disabled={saving() || now().triggers.length === 0}
                                disabledReason={denied() ?? (drafts().length >= MAX_RULES ? `A team can have ${MAX_RULES} rules.` : undefined)}
                                onClick={() => edit([...drafts(), newRule(now().triggers[0].name)])}
                            >
                                Add rule
                            </Button>
                        </div>

                        <Show when={clash()}>
                            <p class="t-body github__problem" role="alert">
                                {GITHUB_MESSAGES.clash}
                            </p>
                            <div>
                                <Button variant="secondary" onClick={() => void load(shownFor)}>
                                    Load their rules
                                </Button>
                            </div>
                        </Show>

                        <div class="github__save">
                            <Button
                                disabled={saving() || clash() || badRepo() || (!dirty() && now().version > 0)}
                                disabledReason={denied()}
                                onClick={() => void save()}
                            >
                                {saving() ? 'Saving…' : 'Save GitHub rules'}
                            </Button>
                            <Show when={dirty() && !saving() && !clash()}>
                                <Button
                                    variant="ghost"
                                    onClick={() => {
                                        setMode(now().mode)
                                        edit(now().base)
                                    }}
                                >
                                    Discard rule changes
                                </Button>
                            </Show>
                            <p class="t-meta" role="status">
                                {note() || (dirty() && can('team:write') ? GITHUB_MESSAGES.unsaved : '')}
                            </p>
                        </div>
                    </>
                )}
            </Show>

            <Show when={can('ticket:read')}>
                <Activity teamId={props.teamId} />
            </Show>
        </section>
    )
}

type RuleRowProps = {
    rule: RuleDraft
    index: number
    last: boolean
    statuses: Status[]
    triggers: Rules['triggers']
    locked: boolean
    denied: string | undefined
    dragging: boolean
    onDragStart: () => void
    onDragEnd: () => void
    onDrop: () => void
    onEdit: (change: Partial<RuleDraft>) => void
    onMove: (by: -1 | 1) => void
    onDelete: () => void
}

function RuleRow(props: RuleRowProps) {
    const name = () => `rule ${props.index + 1}`
    const id = (part: string) => `${props.rule.key}-${part}`
    const ids = () => props.statuses.map((status) => status.id)
    const known = () => props.triggers.map((trigger) => trigger.name)
    const triggers = () => {
        const options = props.triggers.map((trigger) => ({ value: trigger.name, label: whenLabel(trigger.name) }))
        // One this server does not know stays in the list, or the select would show another.
        return known().includes(props.rule.trigger)
            ? options
            : [{ value: props.rule.trigger, label: whenLabel(props.rule.trigger) }, ...options]
    }
    const target = () => (props.rule.to_status_id && ids().includes(props.rule.to_status_id) ? props.rule.to_status_id : '')
    const targets = () => {
        const options = props.statuses.map((status) => ({ value: status.id, label: status.name }))
        return target() ? options : [{ value: '', label: 'Choose a status' }, ...options]
    }
    const conditions = untrack(() => props.rule.closing_only || props.rule.repo !== '')
    const toggle = (statusId: string, on: boolean) => {
        const rest = props.rule.from_status_ids.filter((other) => other !== statusId)
        props.onEdit({ from_status_ids: on ? [...rest, statusId] : rest })
    }

    return (
        <li
            class="github__rule"
            aria-label={`Rule ${props.index + 1}: ${triggerLabel(props.rule.trigger)}`}
            data-dragging={props.dragging ? 'true' : undefined}
            data-off={props.rule.enabled ? undefined : 'true'}
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
                event.preventDefault()
                props.onDrop()
            }}
        >
            <div class="github__head">
                <span
                    class="github__handle"
                    draggable={props.locked ? 'false' : 'true'}
                    aria-hidden="true"
                    title="Drag to reorder"
                    onDragStart={(event) => {
                        event.dataTransfer?.setData('text/plain', props.rule.key)
                        props.onDragStart()
                    }}
                    onDragEnd={() => props.onDragEnd()}
                >
                    <Icon name="drag" size={16} />
                </span>
                <span class="t-body github__number">Rule {props.index + 1}</span>
                <label class="github__check t-body" for={id('on')}>
                    <Checkbox
                        id={id('on')}
                        aria-label={`Use ${name()}`}
                        checked={props.rule.enabled}
                        disabled={props.locked}
                        onChange={(event) => props.onEdit({ enabled: event.currentTarget.checked })}
                    />
                    On
                </label>
                <MoveButtons name={name()} first={props.index === 0} last={props.last} disabledReason={props.denied} onMove={props.onMove} />
                <Button variant="ghost" size="sm" disabledReason={props.denied} aria-label={`Delete ${name()}`} onClick={() => props.onDelete()}>
                    Delete
                </Button>
            </div>

            <Show when={problemOf(props.rule, ids(), known())} fallback={<p class="t-body github__sentence">{sentenceOf(props.rule, props.statuses)}</p>}>
                {(why) => <p class="t-body github__text github__problem">{why()}</p>}
            </Show>

            <div class="github__fields">
                <Select
                    label="When"
                    value={props.rule.trigger}
                    options={triggers()}
                    disabled={props.locked}
                    onChange={(trigger) => props.onEdit({ trigger })}
                />
                <Select
                    label="Move the ticket from"
                    value={props.rule.from}
                    options={FROM}
                    disabled={props.locked}
                    onChange={(from) => props.onEdit({ from: from as RuleDraft['from'] })}
                />
                <Select
                    label="To"
                    value={target()}
                    options={targets()}
                    disabled={props.locked}
                    onChange={(to) => props.onEdit({ to_status_id: to || null })}
                />
            </div>

            <Show when={props.rule.from === 'listed'}>
                <fieldset class="github__from">
                    <legend class="t-meta">Only move it from</legend>
                    <For each={props.statuses} keyed={(status) => status.id}>
                        {(status) => (
                            <label class="github__check t-body" for={id(status().id)}>
                                <Checkbox
                                    id={id(status().id)}
                                    checked={props.rule.from_status_ids.includes(status().id)}
                                    disabled={props.locked}
                                    onChange={(event) => toggle(status().id, event.currentTarget.checked)}
                                />
                                {status().name}
                            </label>
                        )}
                    </For>
                </fieldset>
            </Show>

            {/* Rarely needed, so folded away; open from the start when the rule uses one. */}
            <details class="github__conditions" open={conditions}>
                <summary class="disclosure-summary t-meta" aria-label={`More conditions for ${name()}`}>
                    <DisclosureCaret />
                    More conditions
                </summary>
                {/* The server's exact meaning of the event. */}
                <p class="t-meta github__text github__exact">
                    {props.triggers.find((trigger) => trigger.name === props.rule.trigger)?.description}
                </p>
                <div class="github__more">
                    <label class="github__check t-body" for={id('closing')}>
                        <Checkbox
                            id={id('closing')}
                            checked={props.rule.closing_only}
                            disabled={props.locked}
                            onChange={(event) => props.onEdit({ closing_only: event.currentTarget.checked })}
                        />
                        Only if it says “Fixes”, “Closes” or “Resolves” and the ticket ID
                    </label>
                    <div class="github__repo">
                        <Input
                            label="Only in this repository (optional)"
                            value={props.rule.repo}
                            placeholder="owner/name"
                            readOnly={props.locked}
                            onInput={(repo) => props.onEdit({ repo })}
                            error={repoError(props.rule.repo)}
                        />
                    </div>
                </div>
            </details>
        </li>
    )
}

// What the rules did, newest first. Test mode is only useful with this beside it.
function Activity(props: { teamId: string }) {
    const [log, setLog] = createSignal<Result<{ items: LogEntry[] }> | null>(null)
    let alive = true
    let latest = 0
    onCleanup(() => {
        alive = false
    })
    async function load(teamId: string) {
        const read = (latest += 1)
        const result = await readLog(teamId)
        if (alive && read === latest) setLog(result)
    }
    createEffect(
        () => props.teamId,
        (teamId) => {
            setLog(null)
            void load(teamId)
        },
    )
    const items = () => {
        const now = log()
        return now?.ok ? now.data.items : []
    }

    return (
        <div class="github__activity">
            <div class="github__head">
                <h3 class="t-body github__number">Recent activity</h3>
                <Button variant="ghost" size="sm" aria-label="Refresh recent activity" onClick={() => void load(props.teamId)}>
                    Refresh
                </Button>
            </div>
            <Show when={log()}>
                {(now) => (
                    <Show when={items().length === 0}>
                        <p class="t-meta github__text">{now().ok ? GITHUB_MESSAGES.logEmpty : GITHUB_MESSAGES.logFailed}</p>
                    </Show>
                )}
            </Show>
            <Show when={items().length > 0}>
                <ul class="github__log" aria-label="Recent GitHub activity">
                    <For each={items()} keyed={(entry) => entry.id}>
                        {(entry) => (
                            <li class="github__entry">
                                <span class="t-body">
                                    <a href={`/tickets/${entry().ticket_id}`}>{entry().identifier ?? 'Ticket'}</a> {outcomeOf(entry())}
                                </span>
                                <span class="t-meta">
                                    <a href={entry().url} target="_blank" rel="noreferrer">
                                        {triggerLabel(entry().trigger)}
                                    </a>{' '}
                                    in {entry().repo}, <RelativeTime at={entry().occurred_at} />
                                </span>
                            </li>
                        )}
                    </For>
                </ul>
            </Show>
        </div>
    )
}
