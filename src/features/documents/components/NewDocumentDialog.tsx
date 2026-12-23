import { useNavigate } from '@solidjs/router'
import { createSignal } from 'solid-js'

import { Modal } from '@/components/ui/Modal'
import { ProjectPicker, type ProjectChoice } from '@/features/context/ProjectPicker'

import { makeDocument } from '../newDocument'

// "New document" with All teams picked (LFW-3): nothing says where it goes, so this asks,
// with the same team-then-project list as everywhere else. Team-wide is a choice too.
export function NewDocumentDialog(props: { aspectTypeId: string | null; focus?: 'title' | null; onClose: () => void }) {
    const navigate = useNavigate()
    const [choice, setChoice] = createSignal<ProjectChoice>({ team: null, project: null })
    const [saving, setSaving] = createSignal(false)
    const chosen = () => choice().project !== null || (choice().teamWide === true && choice().team !== null)

    async function create() {
        if (!chosen() || saving()) return
        setSaving(true)
        const { team, project } = choice()
        try {
            await makeDocument(navigate, {
                aspectTypeId: props.aspectTypeId,
                projectId: project,
                teamId: project ? null : team,
                focus: props.focus,
            })
        } finally {
            props.onClose()
        }
    }

    return (
        <Modal
            title={props.aspectTypeId ? 'New aspect' : 'New document'}
            confirm="Create document"
            confirmDisabled={!chosen() || saving()}
            onConfirm={() => void create()}
            onCancel={props.onClose}
        >
            <ProjectPicker
                label="Where it goes"
                placeholder="Choose a project, or team-wide"
                value={choice()}
                allow={{ teamWide: true }}
                onChange={setChoice}
            />
        </Modal>
    )
}
