import { createSignal, createUniqueId, For, Show, untrack } from 'solid-js'

import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { denial } from '@/features/auth'
import { KEY_HINT_EDIT, KEY_TAKEN, keyLetters, keyProblem, projectFailure } from '@/features/hierarchy/projectKey'
import { deleteProject, renameProject, sync, type Project } from '@/sync'

import { refusedName } from '../tickets/components/FirstRunSetup'
import { nameCount, overMessage } from '../tickets/limits'
import '../tickets/components/StatusEditor.css'

/*
┌─ teams ─────────────────────────────────────────
│  ProjectsSection: a team's projects in its settings, with their ticket id letters, to
│  change or delete (LFW-2)
├─ out ───────────────────────────────────────────
│      ProjectsSection   <ProjectsSection teamId={…} />
*/
// As the Swift app's team settings: each project with its letters and Edit, which changes
// the name and the letters together. Edit is a direct call (it needs a connection), so the
// server's answer is shown in the dialog, which stays open until it is saved. Delete is the
// same: it says what goes and what stays, asks for the name when the project has tickets
// (nothing but a server backup brings one back), and changes nothing here until the server
// has done it.

export function ProjectsSection(props: { teamId: string }) {
    const headingId = createUniqueId()
    const projects = () =>
        sync.projects
            .filter((project) => project.team_id === props.teamId)
            .slice()
            .sort((a, b) => a.name.localeCompare(b.name))
    const [editing, setEditing] = createSignal<string | null>(null)
    const editingProject = () => sync.projects.find((project) => project.id === editing())
    const [deleting, setDeleting] = createSignal<string | null>(null)
    const deletingProject = () => sync.projects.find((project) => project.id === deleting())
    const [announcement, setAnnouncement] = createSignal('')
    let heading: HTMLHeadingElement | undefined
    let list: HTMLUListElement | undefined

    function deleted(project: Project) {
        setDeleting(null)
        setAnnouncement(`${project.name} is deleted.`)
        // The row's button had the focus and is gone: the next row's, else the heading.
        queueMicrotask(() => {
            const next = list?.querySelector<HTMLElement>('.status-editor__actions button:not([disabled])')
            ;(next ?? heading)?.focus()
        })
    }

    return (
        <section class="settings__section" aria-labelledby={headingId}>
            <h2
                class="t-section"
                id={headingId}
                tabindex={-1}
                ref={(el) => {
                    heading = el
                }}
            >
                Projects
            </h2>
            <p class="t-meta">The letters are what each project's tickets start with, like MMA in MMA-12.</p>
            <ul
                class="status-editor__list"
                aria-label="Team projects"
                ref={(el) => {
                    list = el
                }}
            >
                <For each={projects()} keyed={(project) => project.id}>
                    {(project) => (
                        <li class="status-editor__row project-editor__row">
                            <span class="project-editor__name">
                                <span class="t-body">{project().name}</span>
                                <Show when={project().key}>
                                    <span class="t-meta project-editor__key">{project().key}</span>
                                </Show>
                            </span>
                            <span class="status-editor__actions">
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    aria-label={`Edit ${project().name}`}
                                    disabledReason={denial('project:write', 'change projects')}
                                    onClick={() => setEditing(project().id)}
                                >
                                    Edit
                                </Button>
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    aria-label={`Delete ${project().name}`}
                                    disabledReason={denial('project:write', 'delete projects')}
                                    onClick={() => {
                                        setAnnouncement('')
                                        setDeleting(project().id)
                                    }}
                                >
                                    Delete
                                </Button>
                            </span>
                        </li>
                    )}
                </For>
            </ul>
            <Show when={projects().length === 0}>
                <p class="t-meta">This team has no projects.</p>
            </Show>
            <Show when={editingProject()} keyed>
                {(project) => <EditProjectDialog project={project} onClose={() => setEditing(null)} />}
            </Show>
            <Show when={deletingProject()} keyed>
                {(project) => (
                    <DeleteProjectDialog project={project} onDeleted={() => deleted(project)} onClose={() => setDeleting(null)} />
                )}
            </Show>
            <p class="visually-hidden" role="status">
                {announcement()}
            </p>
        </section>
    )
}

function EditProjectDialog(props: { project: Project; onClose: () => void }) {
    // What the person typed; null for a field not touched, which follows the project as it
    // is now, so a change made elsewhere while the dialog is open shows and is not saved over.
    const [typedName, setTypedName] = createSignal<string | null>(null)
    const [typedKey, setTypedKey] = createSignal<string | null>(null)
    const [saving, setSaving] = createSignal(false)
    const [nameRefused, setNameRefused] = createSignal<string>()
    const [keyRefused, setKeyRefused] = createSignal<string>()
    const [failure, setFailure] = createSignal<string>()
    let keyField: HTMLInputElement | undefined

    const project = () => sync.projects.find((candidate) => candidate.id === props.project.id) ?? props.project
    const name = () => typedName() ?? project().name
    const key = () => typedKey() ?? project().key ?? ''
    const others = () => sync.projects.filter((candidate) => candidate.id !== project().id)
    const nameError = () =>
        (name().trim() === '' ? 'A project needs a name.' : overMessage('Project name', nameCount(name()))) ?? nameRefused()
    const keyError = () => keyProblem(key(), others()) ?? keyRefused()
    // Only what was changed, against the project as it is now. The server needs a name, so an
    // untouched one is sent as it is; untouched letters are not sent at all.
    const change = () => {
        const nextName = name().trim()
        const typed = typedKey()
        const nextKey = typed && typed !== project().key ? typed : undefined
        return nextName !== project().name || nextKey ? { name: nextName, key: nextKey } : null
    }
    const blocked = () =>
        saving() ||
        name().trim() === '' ||
        overMessage('Project name', nameCount(name())) !== undefined ||
        keyProblem(key(), others()) !== undefined ||
        change() === null

    async function save() {
        const next = change()
        if (blocked() || !next) return
        setSaving(true)
        setNameRefused(undefined)
        setKeyRefused(undefined)
        setFailure(undefined)
        try {
            await renameProject(project().id, next.name, next.key)
            props.onClose()
        } catch (error) {
            if ((error as { code?: unknown }).code === 'project_key_taken') setKeyRefused(KEY_TAKEN)
            else {
                const named = refusedName(error, 'project name')
                if (named) setNameRefused(named)
                else setFailure(projectFailure(error, 'change this project'))
            }
            setSaving(false)
        }
    }

    return (
        <Modal
            title="Edit project"
            confirm={saving() ? 'Saving…' : 'Save'}
            confirmDisabled={blocked()}
            onConfirm={() => void save()}
            onCancel={props.onClose}
        >
            <Input
                label="Name"
                value={name()}
                onInput={(value) => {
                    setTypedName(value)
                    setNameRefused(undefined)
                }}
                required
                count={nameCount(name())}
                error={nameError()}
            />
            <Input
                label="Ticket ID letters"
                value={key()}
                placeholder="Letters"
                ref={(el) => {
                    keyField = el
                }}
                onInput={(value) => {
                    const letters = keyLetters(value)
                    setTypedKey(letters)
                    // Put right in the field itself, so it shows what is sent.
                    if (keyField && keyField.value !== letters) keyField.value = letters
                    setKeyRefused(undefined)
                }}
                hint={KEY_HINT_EDIT}
                error={keyError()}
            />
            <Show when={failure()}>
                <p class="t-meta" role="alert">
                    {failure()}
                </p>
            </Show>
        </Modal>
    )
}

/** What deleting a project takes with it, as the Swift app says it. */
export function deleteConsequence(tickets: number): string {
    return tickets === 0
        ? "This project has no open tickets. Its epics, sprints, milestones and archived tickets are deleted too, and can't be brought back."
        : `${tickets} ${tickets === 1 ? 'ticket is' : 'tickets are'} deleted for good, with all comments and files. So are the project's epics, sprints, milestones and archived tickets.`
}

/** What deleting a project keeps: its documents, which move to its team. */
export function documentsKept(count: number, team: string | undefined): string {
    return `${count === 1 ? 'Its document is' : `Its ${count} documents are`} kept, in ${team ?? 'the team'}.`
}

const sameName = (typed: string, name: string) => typed.trim().toLocaleLowerCase() === name.trim().toLocaleLowerCase()

function DeleteProjectDialog(props: { project: Project; onDeleted: () => void; onClose: () => void }) {
    const [typed, setTyped] = createSignal('')
    const [deleting, setDeleting] = createSignal(false)
    const [failure, setFailure] = createSignal<string>()
    const keptId = createUniqueId()
    // Held from the start: the dialog goes as soon as the project leaves the store, which can be
    // before the call below has returned.
    const { onDeleted } = untrack(() => ({ onDeleted: props.onDeleted }))

    const tickets = () => sync.tickets.filter((ticket) => ticket.project_id === props.project.id).length
    const documents = () => sync.documents.filter((document) => document.project_id === props.project.id).length
    const team = () => sync.teams.find((candidate) => candidate.id === props.project.team_id)?.name
    const sure = () => tickets() === 0 || sameName(typed(), props.project.name)

    async function remove() {
        if (!sure() || deleting()) return
        setDeleting(true)
        setFailure(undefined)
        try {
            await deleteProject(props.project.id)
            onDeleted()
        } catch (error) {
            setFailure(projectFailure(error, 'delete this project'))
            setDeleting(false)
        }
    }

    return (
        <Modal
            title={`Delete “${props.project.name}”`}
            consequence={deleteConsequence(tickets())}
            confirm={deleting() ? 'Deleting…' : 'Delete project'}
            destructive
            confirmDisabled={!sure() || deleting()}
            onConfirm={() => void remove()}
            onCancel={() => {
                if (!deleting()) props.onClose()
            }}
        >
            <Show when={documents() > 0}>
                <p class="t-meta" id={keptId}>
                    {documentsKept(documents(), team())}
                </p>
            </Show>
            <Show when={tickets() > 0}>
                <p class="t-body">
                    To delete it, type its name: <strong>{props.project.name}</strong>
                </p>
                <Input
                    label={`Type ${props.project.name} to delete it`}
                    hideLabel
                    value={typed()}
                    onInput={setTyped}
                    disabled={deleting()}
                />
            </Show>
            <Show when={failure()}>
                <p class="t-meta" role="alert">
                    {failure()}
                </p>
            </Show>
        </Modal>
    )
}
