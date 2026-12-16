import { createEffect, createMemo, createSignal, createUniqueId, For, Show } from 'solid-js'

import { Icon } from '@/components/ui/icons/Icon'
import { Popover } from '@/components/ui/Popover'
import '@/components/ui/RowMenu.css'
import { sync, type Project, type Team } from '@/sync'

import { currentPick } from './pick'
import { ALL_TEAMS, projectGroups } from './rules'
import './context.css'

/*
┌─ context ───────────────────────────────────────
│  ProjectPicker: every place a project is picked (LFW-3). Teams first, then the team's
│  projects; it opens on the team already picked. One team: straight to its projects.
├─ out ───────────────────────────────────────────
│      ProjectPicker   <ProjectPicker label="Project" value={…} onChange={…} allow={{ wholeTeam: true }} />
│      ProjectChoice   { team, project, teamWide? }
├─ example ───────────────────────────────────────
│      field "Project: Red › Apple" → Teams: [All teams] Blue › Red ›  → Red: [All projects in Red] Apple Cherry
*/
// A field-like button (label above, value inside, the Select's caret), opening a panel:
// a popover on a desktop, a bottom sheet on a phone (Popover `auto`). Inside, a list of
// plain buttons. Up and Down move between them, Home and End jump, Enter or Space
// chooses, Left or Backspace goes back to the teams, Escape closes. A screen reader
// hears "Project: Red, Apple" on the field, the level's heading, and which entry is the
// current one.

export type ProjectChoice = {
    /** A team id, ALL_TEAMS, or null when nothing is chosen yet. */
    team: string | null
    /** A project of `team`, or null for the team as a whole. */
    project: string | null
    /** Documents: the team's own documents (no project). */
    teamWide?: boolean
}

type Allow = {
    /** "All teams" at the top of the teams. */
    allTeams?: boolean
    /** "All projects in <team>" at the top of a team's projects. */
    wholeTeam?: boolean
    /** "Team-wide (no project)" at the foot of a team's projects; a function limits it. */
    teamWide?: boolean | ((teamId: string) => boolean)
}

type ProjectPickerProps = {
    label: string
    hideLabel?: boolean
    value: ProjectChoice
    onChange: (choice: ProjectChoice) => void
    allow?: Allow
    /** The teams to offer; every team by default. */
    teams?: Team[]
    disabled?: boolean
    error?: string
    /** The words on the field when nothing is chosen. */
    placeholder?: string
    ref?: (el: HTMLButtonElement) => void
    /** Only a team is wanted (a new project, a team's settings): the teams are the list. */
    teamOnly?: boolean
}

const ITEM = '.project-picker__item'

export function ProjectPicker(props: ProjectPickerProps) {
    const id = createUniqueId()
    const errorId = `${id}-error`
    const labelId = `${id}-label`
    const [open, setOpen] = createSignal(false)
    const teams = () => props.teams ?? sync.teams
    const groups = createMemo(() => projectGroups(teams(), sync.projects))
    const oneTeam = () => groups().length === 1
    const teamName = (teamId: string | null) => sync.teams.find((team) => team.id === teamId)?.name
    const projectName = (projectId: string | null) => sync.projects.find((project) => project.id === projectId)?.name

    const shown = () => {
        const { team, project, teamWide } = props.value
        if (team === ALL_TEAMS) return 'All teams'
        const prefix = oneTeam() || !teamName(team) ? '' : `${teamName(team)} › `
        if (project && projectName(project)) return `${prefix}${projectName(project)}`
        if (teamWide && team) return `${prefix}Team-wide (no project)`
        if (team && teamName(team)) return props.teamOnly ? teamName(team)! : oneTeam() ? 'All projects' : `All projects in ${teamName(team)}`
        return props.placeholder ?? 'Choose a project'
    }
    const empty = () => props.value.team === null && props.value.project === null

    // Which level the panel shows: a team's projects, or the teams (null). Until the person
    // moves between levels it follows the data: the chosen team, else the picked one, else
    // the only one. So a picker opened during the first load, before the teams are here,
    // lands on the right level when they arrive; once the person has moved, it stays put.
    const [movedTo, setMovedTo] = createSignal<{ level: string | null } | null>(null)
    const level = () => {
        const moved = movedTo()
        return moved ? moved.level : openingLevel()
    }
    const openingLevel = () => {
        if (props.teamOnly) return null
        if (oneTeam()) return groups()[0].team.id
        const chosen = props.value.team
        if (chosen && chosen !== ALL_TEAMS && groups().some((group) => group.team.id === chosen)) return chosen
        if (props.value.team === ALL_TEAMS) return null
        const picked = currentPick().team
        return picked && picked !== ALL_TEAMS && groups().some((group) => group.team.id === picked) ? picked : null
    }
    const levelGroup = () => groups().find((group) => group.team.id === level())

    const teamWideAllowed = (teamId: string) => {
        const allowed = props.allow?.teamWide
        return typeof allowed === 'function' ? allowed(teamId) : !!allowed
    }

    let panel: HTMLDivElement | undefined
    function focusFirst() {
        queueMicrotask(() => {
            const items = [...(panel?.querySelectorAll<HTMLElement>(ITEM) ?? [])]
            ;(items.find((item) => item.getAttribute('aria-current') === 'true') ?? items[0])?.focus()
        })
    }
    function goTo(next: string | null) {
        setMovedTo({ level: next })
        focusFirst()
    }
    // The first item takes focus once there is one: on opening, and when the lists arrive
    // after it opened empty. Never away from an item the person is already on.
    createEffect(
        () => (open() ? `${level()}|${groups().length}|${levelGroup()?.projects.length ?? -1}` : null),
        (shape) => {
            if (!shape) return
            queueMicrotask(() => {
                const active = document.activeElement
                if (active instanceof Element && active.closest(ITEM) && panel?.contains(active)) return
                if (active && active !== document.body && !active.closest('.popover')) return
                focusFirst()
            })
        },
    )

    function onKeyDown(event: KeyboardEvent) {
        const items = [...(panel?.querySelectorAll<HTMLElement>(ITEM) ?? [])]
        const at = items.indexOf(document.activeElement as HTMLElement)
        let next: number | null = null
        if (event.key === 'ArrowDown') next = Math.min(at + 1, items.length - 1)
        else if (event.key === 'ArrowUp') next = Math.max(at - 1, 0)
        else if (event.key === 'Home') next = 0
        else if (event.key === 'End') next = items.length - 1
        else if ((event.key === 'ArrowLeft' || event.key === 'Backspace') && level() !== null && !oneTeam()) {
            event.preventDefault()
            goTo(null)
            return
        }
        if (next === null || items.length === 0) return
        event.preventDefault()
        items[next].focus()
    }

    const isCurrent = (choice: ProjectChoice) =>
        props.value.team === choice.team && props.value.project === choice.project && !!props.value.teamWide === !!choice.teamWide

    return (
        <div class="input project-picker">
            <span id={labelId} class={`input__label t-body${props.hideLabel ? ' visually-hidden' : ''}`}>
                {props.label}
            </span>
            <Popover
                label={props.label}
                presentation="auto"
                align="start"
                open={open()}
                onOpenChange={(next) => {
                    if (next) {
                        setMovedTo(null)
                        focusFirst()
                    }
                    setOpen(next)
                }}
                trigger={(trigger) => (
                    <div class="select">
                        <button
                            type="button"
                            id={id}
                            class="input__control select__control project-picker__field"
                            data-empty={empty() ? 'true' : undefined}
                            disabled={props.disabled}
                            aria-labelledby={`${labelId} ${id}`}
                            aria-invalid={props.error ? 'true' : undefined}
                            aria-describedby={props.error ? errorId : undefined}
                            {...trigger}
                            ref={(el: HTMLButtonElement) => {
                                trigger.ref(el)
                                props.ref?.(el)
                            }}
                        >
                            {shown()}
                        </button>
                    </div>
                )}
            >
                {(close) => {
                    const choose = (choice: ProjectChoice) => {
                        props.onChange(choice)
                        close()
                    }
                    return (
                        <div
                            class="project-picker__panel"
                            ref={(el) => {
                                panel = el
                            }}
                            onKeyDown={onKeyDown}
                        >
                            <Show
                                when={levelGroup()}
                                fallback={
                                    <>
                                        <p class="row-menu__head t-overline" id={`${id}-teams`}>
                                            Teams
                                        </p>
                                        {/* Opened during the first load: said, not an empty list. The teams
                                            fill in below when they arrive, and focus moves to the first. */}
                                        <p class="project-picker__empty t-meta" role="status">
                                            {groups().length === 0 ? 'Loading teams…' : ''}
                                        </p>
                                        <ul class="project-picker__list" aria-labelledby={`${id}-teams`}>
                                            <Show when={props.allow?.allTeams && groups().length > 1}>
                                                <li>
                                                    <button
                                                        type="button"
                                                        class="row-menu__item project-picker__item"
                                                        aria-current={isCurrent({ team: ALL_TEAMS, project: null }) ? 'true' : undefined}
                                                        onClick={() => choose({ team: ALL_TEAMS, project: null })}
                                                    >
                                                        All teams
                                                        <Show when={isCurrent({ team: ALL_TEAMS, project: null })}>
                                                            <Icon class="row-menu__check" name="check" size={16} />
                                                        </Show>
                                                    </button>
                                                </li>
                                            </Show>
                                            <For each={groups()} keyed={(group) => group.team.id}>
                                                {(group) => (
                                                    <li>
                                                        <button
                                                            type="button"
                                                            class="row-menu__item project-picker__item"
                                                            aria-current={props.value.team === group().team.id ? 'true' : undefined}
                                                            aria-label={
                                                                props.teamOnly
                                                                    ? undefined
                                                                    : `${group().team.name}, ${group().projects.length} ${group().projects.length === 1 ? 'project' : 'projects'}`
                                                            }
                                                            onClick={() =>
                                                                props.teamOnly ? choose({ team: group().team.id, project: null }) : goTo(group().team.id)
                                                            }
                                                        >
                                                            <span class="project-picker__name">{group().team.name}</span>
                                                            <Show
                                                                when={!props.teamOnly}
                                                                fallback={
                                                                    <Show when={props.value.team === group().team.id}>
                                                                        <Icon class="row-menu__check" name="check" size={16} />
                                                                    </Show>
                                                                }
                                                            >
                                                                <span class="project-picker__count t-meta" aria-hidden="true">
                                                                    {group().projects.length}
                                                                </span>
                                                                <Icon name="caret-right" size={16} />
                                                            </Show>
                                                        </button>
                                                    </li>
                                                )}
                                            </For>
                                        </ul>
                                    </>
                                }
                            >
                                {(group) => (
                                    <>
                                        <Show when={!oneTeam()}>
                                            <button
                                                type="button"
                                                class="row-menu__item project-picker__item project-picker__back"
                                                aria-label="Back to the teams"
                                                onClick={() => goTo(null)}
                                            >
                                                <Icon name="chevron-left" size={16} />
                                                Teams
                                            </button>
                                        </Show>
                                        <p class="row-menu__head t-overline" id={`${id}-team`}>
                                            {group().team.name}
                                        </p>
                                        <ul class="project-picker__list" aria-labelledby={`${id}-team`}>
                                            <Show when={props.allow?.wholeTeam}>
                                                <ChoiceItem
                                                    label={oneTeam() ? 'All projects' : `All projects in ${group().team.name}`}
                                                    current={isCurrent({ team: group().team.id, project: null })}
                                                    onPick={() => choose({ team: group().team.id, project: null })}
                                                />
                                            </Show>
                                            <For
                                                each={group().projects}
                                                keyed={(project) => project.id}
                                                fallback={<li class="project-picker__empty t-meta">No projects in this team yet</li>}
                                            >
                                                {(project: () => Project) => (
                                                    <ChoiceItem
                                                        label={project().name}
                                                        current={isCurrent({ team: group().team.id, project: project().id })}
                                                        onPick={() => choose({ team: group().team.id, project: project().id })}
                                                    />
                                                )}
                                            </For>
                                            <Show when={teamWideAllowed(group().team.id)}>
                                                <ChoiceItem
                                                    label="Team-wide (no project)"
                                                    current={isCurrent({ team: group().team.id, project: null, teamWide: true })}
                                                    onPick={() => choose({ team: group().team.id, project: null, teamWide: true })}
                                                />
                                            </Show>
                                        </ul>
                                    </>
                                )}
                            </Show>
                        </div>
                    )
                }}
            </Popover>
            <Show when={props.error}>
                <span id={errorId} class="input__error t-meta">
                    {props.error}
                </span>
            </Show>
        </div>
    )
}

function ChoiceItem(props: { label: string; current: boolean; onPick: () => void }) {
    return (
        <li>
            <button
                type="button"
                class="row-menu__item project-picker__item"
                aria-current={props.current ? 'true' : undefined}
                onClick={() => props.onPick()}
            >
                <span class="project-picker__name">{props.label}</span>
                <Show when={props.current}>
                    <Icon class="row-menu__check" name="check" size={16} />
                </Show>
            </button>
        </li>
    )
}
