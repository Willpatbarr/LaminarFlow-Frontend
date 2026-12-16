import { useNavigate } from '@solidjs/router'
import { createSignal } from 'solid-js'

import { joinTeam, projectsForTeam, rememberPick, type Team } from '@/sync'

import { codeShapeProblem, describeJoinFailure, normalizeCode } from './inviteCode'
import { announceJoined } from './joined'

/*
┌─ teams ─────────────────────────────────────────
│  the state behind one invite code field: the no-team screen's and the dialog's
├─ out ───────────────────────────────────────────
│      createJoin   { code, setCode, error, busy, ready, submit }
│      openTeam     shows a team just joined: picks it (LFW-3) and opens its tickets, else its page
*/
// The typed code lives only in this signal: it is not saved anywhere and not logged.

export function openTeam(team: Team, navigate: (to: string) => void) {
    // Joining switches to the team: it becomes the pick, so every page starts on it. Kept
    // as it is (not settled): the lists may not have caught up with the new team yet.
    rememberPick({ team: team.id, project: null })
    if (projectsForTeam(team.id).length > 0) navigate(`/tickets?team=${encodeURIComponent(team.id)}`)
    else navigate(`/teams/${team.id}`)
}

export function createJoin(options: { onJoined?: (team: Team) => void } = {}) {
    const navigate = useNavigate()
    const [code, setCodeRaw] = createSignal('')
    const [error, setError] = createSignal<string>()
    const [busy, setBusy] = createSignal(false)

    const setCode = (value: string) => {
        setCodeRaw(value)
        setError(undefined)
    }
    const ready = () => !busy() && normalizeCode(code()) !== ''

    async function submit() {
        if (!ready()) return
        const shape = codeShapeProblem(code())
        if (shape) {
            setError(shape)
            return
        }
        setBusy(true)
        setError(undefined)
        const outcome = await joinTeam(normalizeCode(code()))
        setBusy(false)
        if (!outcome.ok) {
            setError(describeJoinFailure(outcome))
            return
        }
        setCodeRaw('')
        announceJoined(outcome.team, outcome.already)
        options.onJoined?.(outcome.team)
        openTeam(outcome.team, navigate)
    }

    return { code, setCode, error, busy, ready, submit }
}
