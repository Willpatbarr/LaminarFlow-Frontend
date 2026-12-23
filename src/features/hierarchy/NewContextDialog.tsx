import { createSignal, Show, untrack } from 'solid-js'

import { classify } from '@/api/errors'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { ProjectPicker } from '@/features/context/ProjectPicker'
import { createProject, createTeam, sync } from '@/sync'

import { describeSetupFailure, refusedName } from '../tickets/components/FirstRunSetup'
import { nameCount, overMessage } from '../tickets/limits'
import { nameProblem } from './contextActions'
import { KEY_HINT_NEW, KEY_TAKEN, keyLetters, keyProblem, suggestedKey } from './projectKey'

type NewContextDialogProps =
    | { kind: 'team'; workspaceId: string; onCreated: (id: string) => void; onClose: () => void }
    /** No team (All teams is picked): the dialog asks which (LFW-3). */
    | { kind: 'project'; teamId: string | null; onCreated: (id: string) => void; onClose: () => void }

// One dialog for the two, as NewHierarchyDialog is for epic, sprint and milestone: a name,
// Enter creates, Escape cancels. The calls are the store's direct ones (they need a connection),
// so the server's answer is shown here: a refused name on the field, anything else under it.
// A project also takes its ticket id letters (LFW-2); left empty, the server chooses the ones
// the field shows.
export function NewContextDialog(props: NewContextDialogProps) {
    const noun = () => (props.kind === 'team' ? 'Team' : 'Project')
    const [name, setName] = createSignal('')
    const [key, setKey] = createSignal('')
    const [saving, setSaving] = createSignal(false)
    const [refused, setRefused] = createSignal<string>()
    const [keyRefused, setKeyRefused] = createSignal<string>()
    const [failure, setFailure] = createSignal<string>()
    // Read once, as the dialog opens: the team is the dialog's own from then on.
    const [team, setTeam] = createSignal<string | null>(untrack(() => (props.kind === 'project' ? props.teamId : null)))
    const teamName = () => sync.teams.find((candidate) => candidate.id === team())?.name ?? ''
    const asksTeam = untrack(() => props.kind === 'project' && props.teamId === null)
    const isProject = untrack(() => props.kind === 'project')
    let keyField: HTMLInputElement | undefined

    const problem = () => nameProblem(noun(), name())
    const fieldError = () => overMessage(`${noun()} name`, nameCount(name())) ?? refused()
    const suggested = () => suggestedKey(name(), new Set(sync.projects.flatMap((project) => (project.key ? [project.key] : []))))
    const keyError = () => keyProblem(key(), sync.projects) ?? keyRefused()
    const blocked = () =>
        saving() ||
        problem() !== undefined ||
        overMessage('Name', nameCount(name())) !== undefined ||
        (props.kind === 'project' && (team() === null || keyProblem(key(), sync.projects) !== undefined))

    async function create() {
        if (blocked()) return
        setSaving(true)
        setRefused(undefined)
        setKeyRefused(undefined)
        setFailure(undefined)
        try {
            const text = name().trim()
            const row =
                props.kind === 'team'
                    ? await createTeam(props.workspaceId, text)
                    : await createProject(team()!, text, key() || undefined)
            props.onCreated(row.id)
            props.onClose()
        } catch (error) {
            const lower = noun().toLowerCase()
            if ((error as { code?: unknown }).code === 'project_key_taken') setKeyRefused(KEY_TAKEN)
            // A project's only 409 is its letters; a team's is its name.
            else if (props.kind === 'team' && classify(error) === 'conflict') setRefused(`A ${lower} with this name already exists. Choose another name.`)
            else {
                const named = refusedName(error, `${lower} name`)
                if (named) setRefused(named)
                else setFailure(describeSetupFailure(error))
            }
            setSaving(false)
        }
    }

    return (
        <Modal
            title={props.kind === 'team' ? 'New team' : asksTeam ? 'New project' : `New project in ${teamName()}`}
            confirm={`Create ${props.kind}`}
            confirmDisabled={blocked()}
            onConfirm={() => void create()}
            onCancel={props.onClose}
        >
            <Show when={asksTeam}>
                <ProjectPicker
                    label="Team"
                    teamOnly
                    placeholder="Choose a team"
                    value={{ team: team(), project: null }}
                    onChange={(choice) => setTeam(choice.team)}
                />
            </Show>
            <Input
                label="Name"
                value={name()}
                onInput={(value) => {
                    setName(value)
                    setRefused(undefined)
                }}
                required
                count={nameCount(name())}
                error={fieldError()}
            />
            <Show when={isProject}>
                <Input
                    label="Ticket ID letters"
                    value={key()}
                    placeholder={name().trim() === '' ? 'Letters' : suggested()}
                    ref={(el) => {
                        keyField = el
                    }}
                    onInput={(value) => {
                        const letters = keyLetters(value)
                        setKey(letters)
                        // Put right in the field itself, so it shows what is sent.
                        if (keyField && keyField.value !== letters) keyField.value = letters
                        setKeyRefused(undefined)
                    }}
                    hint={KEY_HINT_NEW}
                    error={keyError()}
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
