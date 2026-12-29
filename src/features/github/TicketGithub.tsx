import { For, Show } from 'solid-js'

import { StatusPill } from '@/components/ui/StatusPill'
import { RelativeTime } from '@/features/tickets/components/RelativeTime'
import { isTempId, resolveTicketId } from '@/sync'

import type { Link } from './api'
import { ciLook, createTicketStatus, runLook } from './status'
import './status.css'

/*
┌─ github ────────────────────────────────────────
│  the GitHub section of the ticket page: pull requests, branches, commits, CI
├─ out ───────────────────────────────────────────
│      TicketGithub   <TicketGithub ticketId={…} />
*/
// Not drawn for a ticket with nothing on GitHub, which is every ticket of a team that
// does not use it.

export function TicketGithub(props: { ticketId: string }) {
    const status = createTicketStatus(() => {
        const id = resolveTicketId(props.ticketId)
        return isTempId(id) ? null : id
    })
    const links = (kind: Link['kind']) => (status.data()?.links ?? []).filter((link) => link.kind === kind)
    const some = () => (status.data()?.links.length ?? 0) > 0

    return (
        <Show when={some() || status.failed()}>
            <section class="github-status" aria-labelledby="ticket-github-heading">
                <h2 id="ticket-github-heading" class="t-section">
                    GitHub
                </h2>
                <Show when={status.failed()}>
                    <p class="t-meta">
                        {some()
                            ? 'This may be out of date: GitHub status could not be read again.'
                            : 'Pull requests and CI could not be loaded.'}
                    </p>
                </Show>
                <Show when={some()}>
                    <ul class="github-status__list" aria-label="Pull requests and branches">
                        <For each={links('pull')} keyed={keyOf}>
                            {(link) => <LinkRow link={link()} runs />}
                        </For>
                        <For each={links('branch')} keyed={keyOf}>
                            {/* A pull request's runs are its branch's too: said once. */}
                            {(link) => <LinkRow link={link()} runs={!links('pull').some((pull) => pull.repo === link().repo)} />}
                        </For>
                    </ul>
                    <Show when={links('commit').length > 0}>
                        <details>
                            <summary class="t-body">
                                {links('commit').length} {links('commit').length === 1 ? 'commit' : 'commits'}
                            </summary>
                            <ul class="github-status__list github-status__commits" aria-label="Commits">
                                <For each={links('commit')} keyed={keyOf}>
                                    {(link) => <LinkRow link={link()} />}
                                </For>
                            </ul>
                        </details>
                    </Show>
                </Show>
            </section>
        </Show>
    )
}

const keyOf = (link: Link) => `${link.repo} ${link.kind} ${link.ref}`

const PULL_LOOK = {
    draft: { label: 'Draft', hue: 'slate', active: false },
    open: { label: 'Open', hue: 'blue', active: true },
    merged: { label: 'Merged', hue: 'violet', active: true },
    closed: { label: 'Closed', hue: 'slate', active: true },
} as const

function nameOf(link: Link) {
    if (link.kind === 'pull') return `#${link.ref} ${link.title}`
    if (link.kind === 'branch') return link.ref
    // The first line of the message, as GitHub's own lists show it.
    return `${link.ref.slice(0, 7)} ${link.title.split('\n')[0]}`
}

function LinkRow(props: { link: Link; runs?: boolean }) {
    return (
        <li class="github-status__item">
            <div class="github-status__line">
                <a class="github-status__name t-body" href={props.link.url} target="_blank" rel="noreferrer">
                    {nameOf(props.link)}
                </a>
                <Show when={props.link.state && PULL_LOOK[props.link.state]}>
                    {(look) => <StatusPill label={look().label} hue={look().hue} active={look().active} />}
                </Show>
                <Show when={ciLook(props.link.ci)}>
                    {(look) => <StatusPill label={look().label} hue={look().hue} active={look().active} />}
                </Show>
                <span class="t-meta">
                    {props.link.kind === 'branch' ? 'Branch in ' : ''}
                    {props.link.repo}, <RelativeTime at={props.link.occurred_at} />
                </span>
            </div>
            <Show when={props.runs && props.link.runs.length > 0}>
                <ul class="github-status__runs" aria-label={`CI runs of ${nameOf(props.link)}`}>
                    <For each={props.link.runs} keyed={(run) => run.url}>
                        {(run) => (
                            <li class="github-status__line">
                                <a class="t-meta" href={run().url} target="_blank" rel="noreferrer">
                                    {run().workflow}
                                </a>
                                <StatusPill label={runLook(run()).label} hue={runLook(run()).hue} active={runLook(run()).active} />
                            </li>
                        )}
                    </For>
                </ul>
            </Show>
        </li>
    )
}
