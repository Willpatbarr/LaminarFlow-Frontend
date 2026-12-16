import { createSignal } from 'solid-js'

import { Modal } from '@/components/ui/Modal'

import { ProjectPicker } from './ProjectPicker'

// "Which team?" for something that belongs to one team (its statuses, its settings) when
// All teams is picked (LFW-3). Asked with the same list as every project picker, never
// guessed.
export function AskTeamDialog(props: { title: string; confirm: string; onPick: (teamId: string) => void; onClose: () => void }) {
    const [team, setTeam] = createSignal<string | null>(null)
    return (
        <Modal
            title={props.title}
            confirm={props.confirm}
            confirmDisabled={team() === null}
            onConfirm={() => {
                const chosen = team()
                if (!chosen) return
                props.onClose()
                props.onPick(chosen)
            }}
            onCancel={props.onClose}
        >
            <ProjectPicker
                label="Team"
                teamOnly
                placeholder="Choose a team"
                value={{ team: team(), project: null }}
                onChange={(choice) => setTeam(choice.team)}
            />
        </Modal>
    )
}
