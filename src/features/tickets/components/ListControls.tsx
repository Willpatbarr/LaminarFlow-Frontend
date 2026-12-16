import { createEffect, createSignal, createUniqueId, For, onSettled, Show, untrack } from 'solid-js'

import { Button } from '@/components/ui/Button'
import { DisclosureCaret } from '@/components/ui/DisclosureCaret'
import { Icon } from '@/components/ui/icons/Icon'
import { Input } from '@/components/ui/Input'
import { Popover } from '@/components/ui/Popover'
import { Select } from '@/components/ui/Select'
import { useNarrowScreen } from '@/components/ui/useNarrowScreen'
import { ensureTeamMembers, teamMembers } from '@/features/members/members'
import {
    epicsForProject,
    labelsForProject,
    milestonesForProject,
    sprintsForProject,
    statusesForProject,
    sync,
    type Project,
} from '@/sync'

import {
    COLUMN_FIELDS,
    DEFAULT_GROUP,
    fieldLabel,
    GROUP_FIELDS,
    visibleColumns,
    type ListViewConfig,
} from '../listView/config'
import { fromGroup, PICK_FIELDS, toGroup, type FilterModel, type PickField } from '../listView/filterModel'
import type { Viewer } from '../viewer'
import { Checkbox } from '@/components/ui/Checkbox'

/*
┌─ tickets ───────────────────────────────────────
│  ListControls: the list's filter bar, sort, group and column picker (LAM-106)
├─ out ───────────────────────────────────────────
│      ListControls   <ListControls config={…} onChange={…} projects={…} viewer={…} />
├─ example ───────────────────────────────────────
│      shows ListViewConfig and hands back a whole new one; where it is kept is the caller's
*/
// A controlled view of one `ListViewConfig`: it owns no view state beyond the
// text being typed. Every control builds a new config and calls `onChange`; the
// list writes it to the URL and reads it back. That one value is also what the
// saved views UI will save (LAM-118), so nothing here is private to the screen.

type ListControlsProps = {
    config: ListViewConfig
    onChange: (config: ListViewConfig) => void
    /** The projects on screen: one, a team's, or every team's (LFW-3). */
    projects: Project[]
    viewer: Viewer
    /** Only the search and the filter panel: a board has its columns on the
     *  board itself, and its cards in their own order (LAM-118). */
    filterOnly?: boolean
}

// The list waits a beat after the last key before it rewrites the address; a
// board filters the rows this device holds, which is cheap, so it does not
// wait at all (LAM-148).
const TEXT_DELAY_MS = 250

type Option = { id: string; label: string }

const NONE_LABEL: Record<PickField, string> = {
    status: 'No status',
    assignee: 'Unassigned',
    epic: 'No epic',
    milestone: 'No milestone',
    label: 'No labels',
    sprint: 'No sprint',
}

const LEGEND: Record<PickField, string> = {
    status: 'Status',
    assignee: 'Assignee',
    epic: 'Epic',
    milestone: 'Milestone',
    label: 'Label',
    sprint: 'Sprint',
}

export function ListControls(props: ListControlsProps) {
    const narrow = useNarrowScreen()
    const uid = createUniqueId()
    // Assignees are the projects' teams' people (ADR 0009).
    const teamIds = () => [...new Set(props.projects.map((project) => project.team_id))]
    onSettled(() => {
        for (const team of teamIds()) void ensureTeamMembers(team)
    })
    // Several teams: an option says whose it is, as two teams' "In progress" are two statuses.
    const several = () => teamIds().length > 1
    const teamName = (id: string) => sync.teams.find((team) => team.id === id)?.name ?? 'Another team'
    const each = <T extends { id: string }>(read: (projectId: string) => T[]) =>
        [...new Map(props.projects.flatMap((project) => read(project.id)).map((row) => [row.id, row])).values()]
    const model = () => fromGroup(props.config.filter)
    const columns = () => visibleColumns(props.config)
    const sortKey = () => props.config.sort?.[0]
    // No sort is the list's own order, newest change first: the same thing as
    // sorting by "Updated", descending. One option stands for both (LAM-155),
    // so the direction button always has something to flip.
    const direction = () => sortKey() ?? { field: 'updated_at', desc: true }

    const [text, setText] = createSignal(untrack(() => model()?.text ?? ''))
    let timer: ReturnType<typeof setTimeout> | undefined
    // A link or the back button changed the filter: show it, unless the user is mid-word.
    createEffect(
        () => model()?.text ?? '',
        (next) => {
            if (timer === undefined) setText(next)
        },
    )

    // The panels' fields exist only while open: closed, they are not on the
    // page for anything to find, and the field labels ("Title", "Status") are
    // not repeated down a screen that already has those words in its rows.
    const [filterOpen, setFilterOpen] = createSignal(false)
    const [columnsOpen, setColumnsOpen] = createSignal(false)

    const set = (patch: Partial<ListViewConfig>) => props.onChange({ ...props.config, ...patch })
    const setModel = (next: FilterModel) => set({ filter: toGroup(next) })

    function typeText(value: string) {
        setText(value)
        clearTimeout(timer)
        if (props.filterOnly) {
            timer = undefined
            const current = model()
            if (current) setModel({ ...current, text: value })
            return
        }
        timer = setTimeout(() => {
            timer = undefined
            const current = model()
            if (current) setModel({ ...current, text: value })
        }, TEXT_DELAY_MS)
    }

    function options(field: PickField): Option[] {
        switch (field) {
            case 'status':
                return each(statusesForProject).map((s) => ({ id: s.id, label: several() ? `${s.name} · ${teamName(s.team_id)}` : s.name }))
            case 'assignee': {
                const people = new Map<string, string>()
                for (const team of teamIds())
                    for (const m of teamMembers(team)) if (m.account_id !== props.viewer.accountId) people.set(m.account_id, m.display_name)
                return [{ id: props.viewer.accountId, label: 'You' }, ...[...people].map(([id, label]) => ({ id, label }))]
            }
            case 'epic':
                return each(epicsForProject).map((e) => ({ id: e.id, label: e.name }))
            case 'milestone':
                return each(milestonesForProject).map((m) => ({ id: m.id, label: m.name }))
            case 'label':
                return each(labelsForProject).map((l) => ({ id: l.id, label: several() ? `${l.name} · ${teamName(l.team_id)}` : l.name }))
            case 'sprint':
                return each(sprintsForProject).map((s) => ({ id: s.id, label: s.name }))
        }
    }

    // What is ticked but not known here (a link from another project, a
    // deleted epic) stays listed, so it can be seen and unticked.
    function choices(field: PickField, selected: string[]): Option[] {
        const known = options(field)
        const unknown = selected
            .filter((id) => !known.some((o) => o.id === id))
            .map((id) => ({ id, label: field === 'assignee' ? 'Someone else' : 'Unknown' }))
        return [...known, ...unknown]
    }

    function toggle(current: FilterModel, field: PickField, id: string | null, on: boolean) {
        const pick = current.picks[field]
        const next =
            id === null
                ? { ...pick, none: on }
                : { ...pick, ids: on ? [...pick.ids, id] : pick.ids.filter((x) => x !== id) }
        setModel({ ...current, picks: { ...current.picks, [field]: next } })
    }

    const activeCount = () => {
        const current = model()
        if (!current) return 1
        return (
            (current.text.trim() !== '' ? 1 : 0) +
            PICK_FIELDS.filter((f) => current.picks[f].ids.length > 0 || current.picks[f].none).length
        )
    }

    function pickColumn(field: string, on: boolean) {
        const next = COLUMN_FIELDS.filter((f) => f === 'title' || (f === field ? on : columns().includes(f)))
        set({ columns: next })
    }

    function pickSort(field: string) {
        set({ sort: field === '' ? undefined : [{ field, desc: sortKey()?.desc ?? false }] })
    }

    // The controls as pieces: the desktop bar lays them out in one row with
    // popovers and chips (LAM-213), and a phone puts all but the search in a
    // "View" sheet (LAM-212).
    const searchField = () => (
        <>
            <Show
                when={model()}
                fallback={
                    <p class="t-body list-controls__advanced">
                        This view uses an advanced filter. Clear it to use the search and filter panel.
                    </p>
                }
            >
                <div class="list-controls__search">
                    <Input
                        label="Search"
                        hideLabel
                        placeholder="Search"
                        icon="search"
                        value={text()}
                        onInput={typeText}
                    />
                </div>
            </Show>
        </>
    )

    const groupAndSort = () => (
        <>
            <Show when={!props.filterOnly}>
                <div class="list-controls__select">
                    <Select
                        label="Group by"
                        value={props.config.group ?? ''}
                        options={[
                            { value: '', label: 'No grouping' },
                            ...GROUP_FIELDS.map((f) => ({ value: f, label: fieldLabel(f) })),
                        ]}
                        onChange={(value) => set({ group: value === '' ? undefined : value })}
                    />
                </div>
                <div class="list-controls__select">
                    <Select
                        label="Sort by"
                        value={direction().field === 'updated_at' ? '' : direction().field}
                        options={[
                            { value: '', label: 'Recently updated' },
                            ...COLUMN_FIELDS.filter((f) => f !== 'updated_at').map((f) => ({
                                value: f,
                                label: fieldLabel(f),
                            })),
                        ]}
                        onChange={pickSort}
                    />
                </div>
                <div class="list-controls__direction">
                    <Button
                        variant="secondary"
                        aria-label={`Sort direction: ${direction().desc ? 'descending' : 'ascending'}`}
                        onClick={() => set({ sort: [{ field: direction().field, desc: !direction().desc }] })}
                    >
                        {direction().desc ? 'Descending' : 'Ascending'}
                    </Button>
                </div>
            </Show>
        </>
    )

    const clearFilters = () => (
        <>
            {/* Its room is kept whether or not it is showing, so it appearing
                    moves nothing. */}
            <div class="list-controls__clear">
                <Show when={props.config.filter !== undefined}>
                    <Button variant="ghost" onClick={() => set({ filter: undefined })}>
                        Clear filters
                    </Button>
                </Show>
            </div>
        </>
    )

    // The filter's fields and the columns' checkboxes are written once. A popover
    // holds them on desktop and tablet (LAM-213); the phone's View sheet holds
    // the same pieces under a disclosure each (LAM-212).
    const filterFields = (current: () => FilterModel) => (
        <div class="list-controls__fields">
            <For each={PICK_FIELDS}>
                {(field) => (
                    <fieldset class="list-controls__fieldset">
                        <legend class="t-overline">{LEGEND[field]}</legend>
                        <For each={choices(field, current().picks[field].ids)}>
                            {(option) => (
                                <label class="list-controls__check t-body" for={`${uid}-${field}-${option.id}`}>
                                    <Checkbox
                                        id={`${uid}-${field}-${option.id}`}
                                        checked={current().picks[field].ids.includes(option.id)}
                                        onChange={(event) =>
                                            toggle(model() ?? current(), field, option.id, event.currentTarget.checked)
                                        }
                                    />
                                    {option.label}
                                </label>
                            )}
                        </For>
                        <label class="list-controls__check t-body" for={`${uid}-${field}-none`}>
                            <Checkbox
                                id={`${uid}-${field}-none`}
                                checked={current().picks[field].none}
                                onChange={(event) => toggle(model() ?? current(), field, null, event.currentTarget.checked)}
                            />
                            {NONE_LABEL[field]}
                        </label>
                    </fieldset>
                )}
            </For>
        </div>
    )

    const columnFields = () => (
        <fieldset class="list-controls__fieldset">
            <legend class="visually-hidden">Visible columns</legend>
            <For each={COLUMN_FIELDS}>
                {(field) => (
                    <label class="list-controls__check t-body" for={`${uid}-column-${field}`}>
                        <Checkbox
                            id={`${uid}-column-${field}`}
                            checked={columns().includes(field)}
                            disabled={field === 'title'}
                            onChange={(event) => pickColumn(field, event.currentTarget.checked)}
                        />
                        {fieldLabel(field)}
                    </label>
                )}
            </For>
            <Show when={props.config.columns !== undefined}>
                <Button variant="ghost" size="sm" onClick={() => set({ columns: undefined })}>
                    Reset columns
                </Button>
            </Show>
        </fieldset>
    )

    const filterLabel = () => `Filter${activeCount() > 0 ? ` (${activeCount()})` : ''}`

    // Desktop and tablet: a button, and the fields hang off it.
    const filterButton = () => (
        <Show when={model()}>
            {(current) => (
                <Popover
                    label="Filter"
                    align="start"
                    trigger={(trigger) => (
                        <button type="button" class="button button--secondary list-controls__trigger list-controls__trigger--filter"
                            {...trigger}
                        >
                            {filterLabel()}
                            <DisclosureCaret />
                        </button>
                    )}
                >
                    <div class="list-controls__popover list-controls__popover--filter">{filterFields(current)}</div>
                </Popover>
            )}
        </Show>
    )

    const columnsButton = () => (
        <Show when={!props.filterOnly}>
            <Popover
                label="Columns"
                align="start"
                trigger={(trigger) => (
                    <button type="button" class="button button--secondary list-controls__trigger" {...trigger}>
                        Columns
                        <DisclosureCaret />
                    </button>
                )}
            >
                <div class="list-controls__popover">{columnFields()}</div>
            </Popover>
        </Show>
    )

    // Phone sheet: the same fields, each under a disclosure.
    const filterPanel = () => (
        <Show when={model()}>
            {(current) => (
                <details
                    class="list-controls__panel"
                    open={filterOpen()}
                    onToggle={(event) => setFilterOpen(event.currentTarget.open)}
                >
                    <summary class="t-body list-controls__summary disclosure-summary">
                        <DisclosureCaret />
                        {filterLabel()}
                    </summary>
                    <Show when={filterOpen()}>{filterFields(current)}</Show>
                </details>
            )}
        </Show>
    )

    const columnsPanel = () => (
        <Show when={!props.filterOnly}>
            <details
                class="list-controls__panel"
                open={columnsOpen()}
                onToggle={(event) => setColumnsOpen(event.currentTarget.open)}
            >
                <summary class="t-body list-controls__summary disclosure-summary">
                    <DisclosureCaret />
                    Columns
                </summary>
                <Show when={columnsOpen()}>{columnFields()}</Show>
            </details>
        </Show>
    )

    // Active filters as removable chips (LAM-213). "Clear" is the last thing in
    // the row, next to what it clears.
    type Chip = { key: string; label: string; remove: () => void }
    const chips = (): Chip[] => {
        const current = model()
        if (!current) return []
        const out: Chip[] = []
        if (current.text.trim() !== '')
            out.push({
                key: 'text',
                label: `Title: ${current.text.trim()}`,
                remove: () => {
                    clearTimeout(timer)
                    timer = undefined
                    setText('')
                    setModel({ ...current, text: '' })
                },
            })
        for (const field of PICK_FIELDS) {
            for (const id of current.picks[field].ids) {
                const name = choices(field, current.picks[field].ids).find((o) => o.id === id)?.label ?? 'Unknown'
                out.push({
                    key: `${field}:${id}`,
                    label: `${LEGEND[field]}: ${name}`,
                    remove: () => toggle(model() ?? current, field, id, false),
                })
            }
            if (current.picks[field].none)
                out.push({
                    key: `${field}:none`,
                    label: `${LEGEND[field]}: ${NONE_LABEL[field]}`,
                    remove: () => toggle(model() ?? current, field, null, false),
                })
        }
        return out
    }

    const chipRow = () => (
        <Show when={props.config.filter !== undefined}>
            <div class="list-controls__chips" role="group" aria-label="Active filters">
                <For each={chips()}>
                    {(chip) => (
                        <span class="chip list-controls__chip">
                            {chip.label}
                            <button
                                type="button"
                                class="list-controls__chip-remove"
                                aria-label={`Remove filter ${chip.label}`}
                                onClick={chip.remove}
                            >
                                <Icon name="close" size={14} />
                            </button>
                        </span>
                    )}
                </For>
                <Button variant="ghost" size="sm" aria-label="Clear filters" onClick={() => set({ filter: undefined })}>
                    Clear
                </Button>
            </div>
        </Show>
    )

    // What the sheet holds that differs from the plain list, so a closed sheet
    // still says something is set.
    const changes = () =>
        (props.config.filter !== undefined ? activeCount() : 0) +
        (props.config.group !== DEFAULT_GROUP ? 1 : 0) +
        (props.config.sort !== undefined ? 1 : 0) +
        (props.config.columns !== undefined ? 1 : 0)

    return (
        <Show
            when={narrow() && !props.filterOnly}
            fallback={
                <div class="list-controls" role="group" aria-label={props.filterOnly ? 'Board filter' : 'List view'}>
                    <div class="list-controls__row">
                        {searchField()}
                        {filterButton()}
                        {columnsButton()}
                        {/* One cluster, so a narrow row moves Group, Sort and the direction together (LAM-214). */}
                        <div class="list-controls__order">{groupAndSort()}</div>
                    </div>
                    {chipRow()}
                </div>
            }
        >
            <div class="list-controls list-controls--phone" role="group" aria-label="List view">
                <div class="list-controls__row">
                    {searchField()}
                    <Popover
                        label="View"
                        presentation="auto"
                        trigger={(trigger) => (
                            <button type="button" class="button button--secondary list-controls__view" {...trigger}>
                                View
                                <Show when={changes() > 0}>
                                    <span class="list-controls__view-count t-meta">{changes()}</span>
                                </Show>
                            </button>
                        )}
                    >
                        <div class="list-controls__sheet">
                            {groupAndSort()}
                            {clearFilters()}
                            {filterPanel()}
                            {columnsPanel()}
                        </div>
                    </Popover>
                </div>
            </div>
        </Show>
    )
}
