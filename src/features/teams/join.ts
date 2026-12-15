import { useNavigate } from '@solidjs/router'
import { createSignal } from 'solid-js'

import { joinTeam, projectsForTeam, selectProject, type Team } from '@/sync'

import { codeShapeProblem, describeJoinFailure, normalizeCode } from './inviteCode'
import { announceJoined } from './joined'

/*
┌─ teams ─────────────────────────────────────────
│  the state behind one invite code field: the no-team screen's and the dialog's
├─ out ───────────────────────────────────────────
│      createJoin   { code, setCode, error, busy, ready, submit }
│      openTeam     shows a team just joined: its first project's tickets, else its page
*/
// The typed code lives only in this signal: it is not saved anywhere and not logged.

export function openTeam(team: Team, navigate: (to: string) => void) {
    const first = projectsForTeam(team.id)[0]
    if (first) {
        void selectProject(first.id)
        navigate('/tickets')
    } else navigate(`/teams/${team.id}`)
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
