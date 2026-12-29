import { useParams } from '@solidjs/router'
import { Show, untrack } from 'solid-js'

import { PageLayout } from '@/components/ui/PageLayout'
import { session } from '@/features/auth'
import { TeamNameField } from '@/features/tickets/components/NameEditor'
import { LabelEditor } from '@/features/tickets/components/LabelEditor'
import { GithubSection } from '@/features/github/GithubSection'
import { BoardColumnsSection } from '@/features/teams/BoardColumnsSection'
import { InviteCodeSection } from '@/features/teams/InviteCodeSection'
import { ProjectsSection } from '@/features/teams/ProjectsSection'
import { StatusEditor } from '@/features/tickets/components/StatusEditor'
import { isLoading, labelsForTeam, sync } from '@/sync'

import './team-settings.css'
import { usePageTitle } from './pageTitle'
import { Icon } from '@/components/ui/icons/Icon'
import { DisclosureCaret } from '@/components/ui/DisclosureCaret'
import { useNarrowScreen } from '@/components/ui/useNarrowScreen'

// /teams/:teamId/settings. The team's name, its invite code (ADR 0009), its projects (LFW-2), statuses (LAM-95),
// board columns, GitHub rules and labels (LAM-104); the board's column menu opens the same editor (LAM-107).
export function TeamSettingsPage() {
    const params = useParams<{ teamId: string }>()
    const team = () => sync.teams.find((candidate) => candidate.id === params.teamId)
    const narrow = useNarrowScreen()
    // The Labels section starts folded on a phone, where eight of them would push
    // the rest of the page far down (LAM-188); its count stays in view.
    const labelsOpen = untrack(() => !narrow())
    const busy = () => session.status === 'unknown' || isLoading()
    usePageTitle(() => (team() ? `Team settings · ${team()!.name}` : busy() ? undefined : 'Team not found'))
    return (
        <PageLayout>
        <section aria-busy={busy() ? 'true' : undefined}>
            <Show
                when={!busy()}
                fallback={
                    <p class="visually-hidden" role="status">
                        Loading team settings…
                    </p>
                }
            >
                <Show
                    when={team()}
                    fallback={
                        <>
                            <h1 class="t-screen-title">Team not found</h1>
                            <p class="t-body">
                                This account has no such team. <a href="/tickets">Back to tickets</a>
                            </p>
                        </>
                    }
                >
                    {(found) => (
                        <div class="settings">
                            <p class="t-body">
                                <a class="icon-text" href={`/teams/${found().id}`} aria-label={`← ${found().name}`}>
                                    <Icon name="chevron-left" size={16} />
                                    {found().name}
                                </a>
                            </p>
                            <h1 class="t-screen-title settings__title">Team settings</h1>
                            <section class="settings__section">
                                <h2 class="t-section">Name</h2>
                                <TeamNameField teamId={found().id} name={found().name} />
                            </section>
                            {/* Owners and admins only (ADR 0009); a member's page has no such section. */}
                            <InviteCodeSection teamId={found().id} role={found().my_role} />
                            <ProjectsSection teamId={found().id} />
                            <section class="settings__section">
                                <h2 class="t-section">Statuses</h2>
                                <p class="t-meta">
                                    Rename, reorder, add or delete. No status is special: even the first three can go.
                                </p>
                                <StatusEditor teamId={found().id} />
                            </section>
                            <BoardColumnsSection teamId={found().id} />
                            <GithubSection teamId={found().id} />
                            <details class="settings__section settings__collapsible" open={labelsOpen}>
                                <summary class="disclosure-summary settings__summary">
                                    <DisclosureCaret />
                                    <h2 class="t-section">Labels</h2>
                                    <span class="t-meta settings__count">({labelsForTeam(found().id).length})</span>
                                </summary>
                                <div class="settings__body">
                                    <p class="t-meta">
                                        How a ticket is marked as a bug, a feature or a task. Names are unique in the team.
                                    </p>
                                    <LabelEditor teamId={found().id} />
                                </div>
                            </details>
                            <section class="settings__section">
                                <h2 class="t-section">Aspect types</h2>
                                <p class="t-meta">The labeled fields a document can have.</p>
                                <p class="t-body">
                                    <a href={`/teams/${found().id}/aspect-types`}>Edit aspect types</a>
                                </p>
                            </section>
                        </div>
                    )}
                </Show>
            </Show>
        </section>
        </PageLayout>
    )
}
