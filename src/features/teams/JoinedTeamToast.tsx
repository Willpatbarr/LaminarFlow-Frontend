import { createEffect, Show } from 'solid-js'

import { Toast } from '@/components/ui/Toast'
import { sync } from '@/sync'

import { JOIN_MESSAGES } from './inviteCode'
import { clearJoined, lastJoined } from './joined'

// "Joined Design", or "You're already in Design" when the code was for a team this
// account is in: the app has switched to it either way. No timer, as every toast here.
export function JoinedTeamToast() {
    createEffect(
        () => sync.active,
        (active) => {
            if (!active) clearJoined()
        },
    )
    return (
        <Show when={lastJoined()}>
            {(joined) => (
                <Toast
                    hue="blue"
                    mark="check"
                    title={joined().already ? JOIN_MESSAGES.already(joined().team.name) : JOIN_MESSAGES.joined(joined().team.name)}
                    onDismiss={clearJoined}
                />
            )}
        </Show>
    )
}
