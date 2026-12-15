import { createSignal } from 'solid-js'

import type { Team } from '@/sync'

// The last team joined, for the toast that says so. Module level because the dialog
// (or the no-team screen) that joined has gone by the time the toast shows.
const [joined, setJoined] = createSignal<{ team: Team; already: boolean } | null>(null)

export const lastJoined = joined
export const announceJoined = (team: Team, already: boolean) => setJoined({ team, already })
export const clearJoined = () => setJoined(null)
