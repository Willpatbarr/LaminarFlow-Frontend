import { createSignal, createUniqueId, For, Show } from 'solid-js'

import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { denial } from '@/features/auth'
import { KEY_HINT_EDIT, KEY_TAKEN, keyLetters, keyProblem, projectFailure } from '@/features/hierarchy/projectKey'
import { renameProject, sync, type Project } from '@/sync'

import { refusedName } from '../tickets/components/FirstRunSetup'
import { nameCount, overMessage } from '../tickets/limits'
import '../tickets/components/StatusEditor.css'

/*
┌─ teams ─────────────────────────────────────────
│  ProjectsSection: a team's projects in its settings, with their ticket id letters (LFW-2)
├─ out ───────────────────────────────────────────
│      ProjectsSection   <ProjectsSection teamId={…} />
*/
// As the Swift app's team settings: each project with its letters and Edit, which changes
// the name and the letters together. Edit is a direct call (it needs a connection), so the
// server's answer is shown in the dialog, which stays open until it is saved.

export function ProjectsSection(props: { teamId: string }) {
    const headingId = createUniqueId()
    const projects = () =>
        sync.projects
            .filter((project) => project.team_id === props.teamId)
            .slice()
            .sort((a, b) => a.name.localeCompare(b.name))
    const [editing, setEditing] = createSignal<string | null>(null)
    const editingProject = () => sync.projects.find((project) => project.id === editing())

    return (
        <section class="settings__section" aria-labelledby={headingId}>
            <h2 class="t-section" id={headingId}>
                Projects
            </h2>
            <p class="t-meta">The letters are what each project's tickets start with, like MMA in MMA-12.</p>
            <ul class="status-editor__list" aria-label="Team projects">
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
