import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'

import { createJoin } from './join'

/*
┌─ teams ─────────────────────────────────────────
│  "Join a team" from the sidebar, beside "New team": one field, the code
├─ out ───────────────────────────────────────────
│      JoinTeamDialog   <JoinTeamDialog onClose />
*/
// Mount to open. Joining is a direct call that needs the server, so nothing is queued:
// offline, the field says so and the code stays typed for when the connection is back.
export function JoinTeamDialog(props: { onClose: () => void }) {
    const join = createJoin({ onJoined: () => props.onClose() })
    return (
        <Modal
            title="Join a team"
            describedBy="join-team-help"
            confirm={join.busy() ? 'Joining…' : 'Join team'}
            confirmDisabled={!join.ready()}
            onConfirm={() => void join.submit()}
            onCancel={props.onClose}
        >
            <p id="join-team-help" class="t-body join-team__help">
                Enter the invite code a team owner or admin gave you.
            </p>
            <Input
                label="Invite code"
                value={join.code()}
                onInput={join.setCode}
                placeholder="ABCDE-FGHJK"
                required
                error={join.error()}
            />
        </Modal>
    )
}
