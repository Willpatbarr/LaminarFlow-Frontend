import type { JSX } from '@solidjs/web'
import { Show } from 'solid-js'

import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { PageLayout } from '@/components/ui/PageLayout'

import { createJoin } from './join'
import './teams.css'

/*
┌─ teams ─────────────────────────────────────────
│  what a signed-in account in no team sees, on every team route (ADR 0009)
├─ out ───────────────────────────────────────────
│      NoTeamScreen   <NoTeamScreen createForm creating onCreating />
*/
// A new account is in no team. Everything in the app belongs to one, so this screen
// stands in for every page that would show a team's things, a deep link included: it
// says why there is nothing, and offers the two ways out. The code comes first because
// it is the usual way in; making a team of one's own is the quieter choice, and opens
// the form that makes a team and its first project (`createForm`, the caller's).
//
// `creating` is the caller's, so the form can stay on screen after the team exists and
// its project is still to make (a failure there is shown where it happened).
export function NoTeamScreen(props: { createForm: () => JSX.Element; creating: boolean; onCreating: (creating: boolean) => void }) {
    const join = createJoin()
    const creating = () => props.creating
    const setCreating = (value: boolean) => props.onCreating(value)
    return (
        <PageLayout size="reading">
            <Show
                when={!creating()}
                fallback={
                    <div class="no-team">
                        {props.createForm()}
                        <hr class="no-team__divider" aria-hidden="true" />
                        <div>
                            <Button variant="secondary" onClick={() => setCreating(false)}>
                                Use an invite code instead
                            </Button>
                        </div>
                    </div>
                }
            >
            <div class="no-team">
                <h1 class="t-screen-title">Join a team</h1>
                <p class="t-body no-team__lede">
                    You're not in a team yet. Enter the invite code someone gave you, or create a team of your own.
                </p>
                <form
                    class="no-team__join"
                    onSubmit={(event) => {
                        event.preventDefault()
                        void join.submit()
                    }}
                >
                    <Input
                        label="Invite code"
                        value={join.code()}
                        onInput={join.setCode}
                        placeholder="ABCDE-FGHJK"
                        required
                        error={join.error()}
                    />
                    <div>
                        <Button type="submit" disabled={!join.ready()}>
                            {join.busy() ? 'Joining…' : 'Join team'}
                        </Button>
                    </div>
                </form>
                <hr class="no-team__divider" aria-hidden="true" />
                <div class="no-team__create">
                    <p class="t-body no-team__lede">Starting something new?</p>
                    <div>
                        <Button variant="secondary" onClick={() => setCreating(true)}>
                            Create a team
                        </Button>
                    </div>
                </div>
            </div>
            </Show>
        </PageLayout>
    )
}
