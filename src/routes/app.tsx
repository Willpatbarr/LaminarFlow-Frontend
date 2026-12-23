import { useLocation, useNavigate, type RouteSectionProps } from '@solidjs/router'
import { createEffect, createMemo, createSignal, onSettled, Show, untrack, type ComponentProps } from 'solid-js'

import { AppShell } from '@/components/ui/AppShell'
import { ConnectionIndicator } from '@/components/ui/ConnectionIndicator'
import { useNarrowScreen } from '@/components/ui/useNarrowScreen'
import { SideNav, type SideNavLink } from '@/components/ui/SideNav'
import { can, logout, RequireAuth, SessionExpiredBanner, SessionUnreachable, session } from '@/features/auth'
import { ThemeSwitch } from '@/features/theme'
import { AccountMenuItems } from '@/features/settings/AccountMenuItems'
import { LeaveContext } from '@/features/settings/leave'
import { contextActions } from '@/features/hierarchy/contextActions'
import { NewContextDialog } from '@/features/hierarchy/NewContextDialog'
import { NewHierarchyDialog } from '@/features/hierarchy/NewHierarchyDialog'
import { filteredProjectId } from '@/features/documents/projectFilter'
import { KINDS, type Kind } from '@/features/hierarchy/kinds'
import { clearMembers, refreshMembers } from '@/features/members/members'
import { clearReviewFeed, loadNeedsMine, needsMine, pendingSignature } from '@/features/review/feed'
import { useEditorLinks } from '@/features/links/editorLinks'
import { CommandPalette } from '@/features/search/CommandPalette'
import { openPalette } from '@/features/search/paletteState'
import { hintFor, installShortcutListener, ShortcutHelp, useScope, useShortcut } from '@/features/shortcuts'
import { NewTicketDialog } from '@/features/tickets/components/NewTicketDialog'
import { FirstRunSetup } from '@/features/tickets/components/FirstRunSetup'
import { JoinTeamDialog } from '@/features/teams/JoinTeamDialog'
import { DashboardRemovedToast } from '@/features/dashboard/components/RemovedToast'
import { JoinedTeamToast } from '@/features/teams/JoinedTeamToast'
import { NoTeamScreen } from '@/features/teams/NoTeamScreen'
import { ToastOverflow } from '@/components/ui/ToastOverflow'
import { MentionLinkToast } from '@/features/links/mentionOffer'
import { UnlinkedToast } from '@/features/links/unlinkUndo'
import { ArchivedDocumentToast } from '@/features/documents/components/ArchivedDocumentToast'
import { MadeAspectToast } from '@/features/documents/components/MadeAspectToast'
import { ReviewRequestedToast } from '@/features/review/ReviewRequestedToast'
import { ArchiveUndoToast } from '@/features/tickets/components/ArchiveUndoToast'
import { CreatedTicketToast } from '@/features/tickets/components/CreatedTicketToast'
import { DeletedStatusToast } from '@/features/tickets/components/DeletedStatusToast'
import { LogoutConfirm } from '@/features/syncstatus/components/LogoutConfirm'
import { PendingChanges } from '@/features/syncstatus/components/PendingChanges'
import { SyncTroubleToast } from '@/features/syncstatus/components/SyncTroubleToast'
import { prefill, scopeOf, setPick, useAddressPick } from '@/features/context/pick'
import { addressForTeamChange, ALL_TEAMS, teamChoices } from '@/features/context/rules'
import { NewDocumentDialog } from '@/features/documents/components/NewDocumentDialog'
import { closeDocumentAsk, documentAsk } from '@/features/documents/newDocument'
import { boardById, boardsForProject, needsSetup, pendingSummary, savedViewsForTeam, sync, unsyncedCount } from '@/sync'

import { usePageTitle } from './pageTitle'
import { viewer } from './viewer'
import { useRekeyRoute } from './rekey'

// Only destinations that exist. Each new screen adds its line here.
const LINKS: SideNavLink[] = [
    { label: 'Dashboard', href: '/', icon: 'dashboard' },
    { label: 'Tickets', href: '/tickets', icon: 'list' },
    { label: 'Epics', href: '/epics', icon: 'epic' },
    { label: 'Sprints', href: '/sprints', icon: 'sprint' },
    { label: 'Milestones', href: '/milestones', icon: 'milestone' },
    { label: 'Documents', href: '/documents', icon: 'document' },
    { label: 'Needs my review', href: '/reviews', icon: 'review' },
    { label: 'Views', href: '/views', icon: 'views' },
]

// With no team there is nothing but the account to see: only these pages are shown as they are.
const TEAMLESS_PATHS = ['/settings', '/settings/tokens']

// The one link the sidebar has while the account is in no team: back to where it can join one.
const NO_TEAM_LINKS: SideNavLink[] = [{ label: 'Join a team', href: '/', icon: 'team' }]

// Every team route, a deep link included, while the account is in no team (ADR 0009).
// "Create a team" there is the first-run form: a team and its first project in one go.
function NoTeamPage(props: { creating: boolean; onCreating: (creating: boolean) => void }) {
    usePageTitle(() => 'Join a team')
    return (
        <NoTeamScreen
            creating={props.creating}
            onCreating={props.onCreating}
            createForm={() => <FirstRunSetup viewer={viewer()} />}
        />
    )
}

// The layout every signed-in route renders inside; login and sign-up are
// outside it. The guard wraps the whole shell so an anonymous user sees none
// of it, and the shell itself renders while the session is still `unknown`:
// the rail in its loading state, and the routed page (which sees the same
// session and draws its own loading state) in the content area, so the page
// does not flash blank and then rearrange.
//
// Two kinds of "you are not signed in" meet here, and only one redirects. A
// visitor with no session is `anonymous` and the guard sends them to /login.
// Someone whose session ended while they worked stays `authenticated` with
// `session.expired` set: they keep the page, and the banner asks them to sign
// in where they are.
export function AppLayout(props: RouteSectionProps) {
    const navigate = useNavigate()
    const location = useLocation()
    // Internal links in every editor below: titles, navigation, the picker.
    useEditorLinks()
    // A temporary id in the address becomes the real one once the engine re-keys it.
    useRekeyRoute()
    // The remembered team-and-project pick and the address follow each other (LFW-3).
    useAddressPick()
    // Below 768px the nav is a drawer and the sync status lives in the top bar.
    const narrow = useNarrowScreen()
    const [confirmingLogout, setConfirmingLogout] = createSignal(false)
    // Said when the sign-out warning closes by itself because everything synced (LKIT-41).
    const [logoutNote, setLogoutNote] = createSignal('')
    // The epic, sprint or milestone being made from the sidebar (LAM-105).
    const [making, setMaking] = createSignal<Kind | null>(null)
    // A team, or a project in the team in view, being made from the sidebar (LAM-199).
    const [makingContext, setMakingContextRaw] = createSignal<'team' | 'project' | null>(null)
    // A first team lands on the tickets page, which asks for its first project.
    let teamWasFirst = false
    const setMakingContext = (kind: 'team' | 'project' | null) => {
        if (kind === 'team') teamWasFirst = untrack(() => noTeam())
        setMakingContextRaw(kind)
    }
    // "Join a team", beside "New team" (ADR 0009).
    const [joining, setJoining] = createSignal(false)
    // The ticket being made from the search palette's command (LAM-115).
    const [creatingTicket, setCreatingTicket] = createSignal(false)
    // The keyboard shortcut sheet (`?`, LAM-124).
    const [helping, setHelping] = createSignal(false)
    // The one keydown listener for every shortcut; each screen binds its own keys.
    onSettled(() => installShortcutListener())
    // "Needs my review": asked for once there is an account, and again whenever
    // a review request appears or changes state (they arrive on the change feed).
    createEffect(
        () => ({ me: session.me?.account_id ?? '', changed: pendingSignature(), live: sync.active }),
        ({ me, live }) => {
            if (me && live) void loadNeedsMine(me)
        },
    )
    // The server has answered and this account is in no team (ADR 0009): every page of a
    // team's things is the no-team screen instead. Not while the list is still coming or
    // failed - that is the pages' own loading and failure state.
    const noTeam = () => sync.active && sync.loaded && sync.hydrated && sync.teams.length === 0
    // "Create a team" on that screen opened the first-run form. It stays until there is a
    // project too, so a project that failed after its team was made is retried in place.
    const [firstRun, setFirstRun] = createSignal(false)
    const teamless = () =>
        !TEAMLESS_PATHS.includes(location.pathname) && (noTeam() || (firstRun() && sync.hydrated && needsSetup()))
    createEffect(
        () => sync.active && !needsSetup() && !noTeam(),
        (done) => {
            if (done) setFirstRun(false)
        },
    )
    // A team joined (here, in another tab or on another device: `team.joined` lists everything
    // again) brings new teammates: the names and pickers ask again.
    createEffect(
        () => sync.teams.map((team) => team.id).join(','),
        (ids, previous) => {
            if (previous !== undefined && ids !== previous && ids !== '') refreshMembers()
        },
    )
    const HINTS: Record<string, 'nav.dashboard' | 'nav.tickets' | 'nav.documents'> = {
        '/': 'nav.dashboard',
        '/tickets': 'nav.tickets',
        '/documents': 'nav.documents',
    }
    const links = createMemo(() =>
        noTeam() ? NO_TEAM_LINKS : LINKS.map((link) => {
            const hint = HINTS[link.href] ? hintFor(HINTS[link.href]) : undefined
            return link.href === '/reviews' && needsMine().length > 0
                ? { ...link, note: String(needsMine().length) }
                : { ...link, hint }
        }),
    )
    // The sync status rows. A 401 means the server answered, so it reads
    // "Signed out", not "Offline"; and while signed out the pending row is left
    // out (the banner says how many changes are waiting), so the rail stays one
    // row shorter exactly when the banner is taking space above.
    const statusRows = () => (
        <>
            <Show when={!session.expired}>
                <PendingChanges />
            </Show>
            <ConnectionIndicator
                state={session.expired ? 'signed_out' : sync.connection}
                syncing={!session.expired && pendingSummary()?.reason === 'waiting' ? pendingSummary()!.count : 0}
            />
        </>
    )
    // The first /auth/me got no usable answer: nothing more to wait for, and
    // the content area says so instead of showing a placeholder for ever.
    const unreachable = () => session.status === 'unknown' && session.loadFailure !== null
    // The first /auth/me is still on its way.
    const stillAsking = () => session.status === 'unknown' && session.loadFailure === null

    // The team in view comes from the URL, so a link to a team, a project or a
    // board always shows the right sidebar: /teams/:id names it, /projects/:id
    // and /boards/:id name a project and so its team, a list page names it in its
    // query (`team=`, `project=`), and anywhere else it is the remembered pick (LFW-3).
    // `scope().team` is a team id or ALL_TEAMS.
    const scope = createMemo(() => scopeOf(location.pathname, location.search))
    const allTeams = () => scope().team === ALL_TEAMS
    const activeTeamId = createMemo(() => {
        const team = scope().team
        return team && team !== ALL_TEAMS ? team : undefined
    })
    // The project the URL is about (a project page, a board's project, or the /documents filter): where "New document"
    // files a document from the palette. Anywhere else there is no obvious project (team-wide).
    const projectInView = () => {
        const path = location.pathname
        const project = /^\/projects\/([^/]+)/.exec(path)
        if (project) return decodeURIComponent(project[1])
        const board = /^\/boards\/([^/]+)/.exec(path)
        if (board) return boardById(decodeURIComponent(board[1]))?.project_id ?? null
        // /documents filtered to a project: the palette files it there, as the page's own button does (LAM-170).
        if (path === '/documents') {
            const filtered = filteredProjectId(location.search)
            return filtered && sync.projects.some((p) => p.id === filtered) ? filtered : null
        }
        return null
    }
    // What the shell's "new …" forms start on (LFW-3): the project in view, else the pick's
    // project, else the team's only one; with none (several projects, All teams) the form asks.
    const start = () => {
        const inView = projectInView()
        const project = inView ? sync.projects.find((p) => p.id === inView) : undefined
        return project ? { team: project.team_id, project: project.id } : prefill(scope())
    }
    const homeBoard = () => {
        const project = start().project
        return project ? boardsForProject(project)[0] : undefined
    }
    const canMake = () => sync.projects.length > 0
    // Shortcuts that belong to the shell. `C` is the fallback anywhere; the
    // ticket list binds its own, which wins while it is on screen.
    useShortcut('help.open', () => setHelping(true))
    useShortcut('nav.dashboard', () => navigate('/'))
    useShortcut('nav.tickets', () => navigate('/tickets'))
    useShortcut('nav.documents', () => navigate('/documents'))
    useShortcut('nav.settings', () => navigate('/settings'))
    useShortcut(
        'nav.board',
        () => navigate(`/boards/${homeBoard()!.id}`),
        () => homeBoard() !== undefined,
    )
    // `mod+enter` in the New ticket dialog is handled by the dialog itself; the
    // scope keeps it on the help sheet wherever the app is.
    useScope('global')
    useShortcut(
        'ticket.new',
        () => setCreatingTicket(true),
        canMake,
    )
    // Where the user is, for the top bar on a narrow screen: the nav entry the
    // path is under, else the project or saved view named in it.
    const pageTitle = () => {
        const path = location.pathname
        if (teamless()) return 'Join a team'
        // `/` and `/tickets` own only themselves: `/tickets/:id` is one ticket, not the list.
        const link = LINKS.filter((l) =>
            l.href === '/' || l.href === '/tickets' ? path === l.href : path === l.href || path.startsWith(`${l.href}/`),
        ).sort(
            (a, b) => b.href.length - a.href.length,
        )[0]
        if (link) return link.label
        const project = /^\/projects\/([^/]+)/.exec(path)
        if (project) return sync.projects.find((p) => p.id === decodeURIComponent(project[1]))?.name ?? 'Project'
        const board = /^\/boards\/([^/]+)/.exec(path)
        if (board) {
            const found = boardById(decodeURIComponent(board[1]))
            const owner = found && sync.projects.find((p) => p.id === found.project_id)
            return owner ? `${owner.name} · Board` : 'Board'
        }
        if (path === '/settings/tokens') return 'API tokens'
        if (path === '/settings') return 'Settings'
        if (path.startsWith('/tickets/')) return 'Ticket'
        if (path.startsWith('/teams/')) return 'Team'
        return 'LaminarFlow'
    }
    const teams = createMemo(() => sync.teams.toSorted((a, b) => a.name.localeCompare(b.name)))
    const teamNameOf = (id: string) => teams().find((team) => team.id === id)?.name ?? ''
    // The team's projects; under All teams, every team's, under a heading per team.
    const projectLinks = () =>
        allTeams()
            ? teams().flatMap((team) =>
                  sync.projects
                      .filter((project) => project.team_id === team.id)
                      .toSorted((a, b) => a.name.localeCompare(b.name))
                      .map((project) => ({ label: project.name, href: `/projects/${project.id}`, group: team.name })),
              )
            : sync.projects
                  .filter((project) => project.team_id === activeTeamId())
                  .toSorted((a, b) => a.name.localeCompare(b.name))
                  .map((project) => ({ label: project.name, href: `/projects/${project.id}` }))

    // The team's saved views, one link each. A private one gets a lock (LAM-227); both
    // say their scope in their name. The server sends a person only their own private
    // views, so the mark is a reminder, not a filter.
    const viewLinks = () =>
        (allTeams() ? teams().flatMap((team) => savedViewsForTeam(team.id)) : savedViewsForTeam(activeTeamId() ?? '')).map((view) => ({
            label: view.name,
            href: `/views/${view.id}`,
            scope: view.is_shared ? ('team' as const) : ('private' as const),
            group: allTeams() ? teamNameOf(view.team_id) : undefined,
        }))

    // The sidebar's create actions: an epic, sprint or milestone in the home project, and
    // (LAM-199) a team, or a project in the team in view. Each is there for those who may use it.
    const activeTeam = () => teams().find((t) => t.id === activeTeamId())
    const createActions = () => {
        const items: NonNullable<ComponentProps<typeof SideNav>['create']> =
            canMake() && can('ticket:write')
                ? (['epic', 'sprint', 'milestone'] as const).map((kind) => ({
                      label: `New ${KINDS[kind].singular}`,
                      icon: kind,
                      onClick: () => setMaking(kind),
                  }))
                : []
        if (sync.active && (teams().length > 0 || noTeam())) {
            const team = activeTeam() ?? (allTeams() ? ('ask' as const) : undefined)
            for (const action of contextActions({ can, team, offline: sync.connection === 'offline' })) {
                items.push({ label: action.label, icon: action.icon, disabledReason: action.disabledReason, onClick: () => setMakingContext(action.kind) })
            }
            // Joining needs a connection too, but the dialog says so itself; the button stays live.
            // In no team the sidebar's one link is already the way to join.
            if (!noTeam()) items.push({ label: 'Join a team', icon: 'team', plain: true, onClick: () => setJoining(true) })
        }
        return items.length > 0 ? items : undefined
    }

    // `logout` does not reject: the store is cleared even if the request
    // failed, so landing on /login is unconditional. The guard has already
    // redirected by now, with this page as `returnTo`; going to plain /login
    // is the point of logging out, so that is replaced.
    async function leave() {
        setConfirmingLogout(false)
        await logout()
        clearMembers()
        clearReviewFeed()
        navigate('/login', { replace: true })
    }

    // Signing out empties the local database, so anything not yet on the server
    // would be lost: ask first, but only when there is something to lose.
    function askToLeave() {
        setLogoutNote('')
        if (unsyncedCount() > 0) setConfirmingLogout(true)
        else void leave()
    }

    return (
        <RequireAuth>
            <AppShell
                title={pageTitle()}
                route={location.pathname}
                onSearch={openPalette}
                status={
                    <Show when={sync.active}>
                        {statusRows()}
                    </Show>
                }
                nav={
                    <SideNav
                        links={links()}
                        teams={
                            teams().length > 0 && scope().team
                                ? {
                                      options: teamChoices(teams()),
                                      value: scope().team!,
                                      onChange: (id) => {
                                          // The pick changes now; a page that shows it follows.
                                          setPick({ team: id, project: null })
                                          const to = addressForTeamChange(location.pathname, location.search, id)
                                          if (to) navigate(to)
                                      },
                                  }
                                : undefined
                        }
                        projects={teams().length > 0 ? projectLinks() : undefined}
                        views={teams().length > 0 ? viewLinks() : undefined}
                        create={createActions()}
                        search={{ onClick: openPalette, hint: hintFor('palette.toggle') }}
                        userName={session.me?.display_name}
                        account={<ThemeSwitch />}
                        help={{ onClick: () => setHelping(true), hint: hintFor('help.open') }}
                        settings={{
                            href: '/settings',
                            hint: hintFor('nav.settings'),
                        }}
                        menu={<AccountMenuItems onLogout={askToLeave} />}
                        loading={stillAsking()}
                        status={
                            <Show when={sync.active && !narrow()}>{statusRows()}</Show>
                        }
                        onLogout={askToLeave}
                        route={location.pathname}
                    />
                }
                banners={
                    <SessionExpiredBanner
                        waiting={unsyncedCount()}
                        onSignedIn={({ sameAccount }) => {
                            // Someone else's account has none of this
                            // account's tickets: the page they were on is not
                            // theirs to show.
                            if (!sameAccount) navigate('/', { replace: true })
                        }}
                    />
                }
                toasts={
                    <Show when={sync.active}>
                        <SyncTroubleToast />
                        <ArchiveUndoToast />
                        <ArchivedDocumentToast />
                        <DeletedStatusToast />
                        <CreatedTicketToast />
                        <ReviewRequestedToast />
                        <MadeAspectToast />
                        <MentionLinkToast />
                        <UnlinkedToast />
                        <JoinedTeamToast />
                        <DashboardRemovedToast />
                        <ToastOverflow />
                    </Show>
                }
            >
                <LeaveContext value={askToLeave}>
                    <Show when={unreachable()} fallback={teamless() ? <NoTeamPage creating={firstRun()} onCreating={setFirstRun} /> : props.children}>
                        <SessionUnreachable />
                    </Show>
                </LeaveContext>
            </AppShell>
            <CommandPalette
                documentTarget={() => ({ projectId: projectInView(), teamId: activeTeamId() ?? null })}
                // New note (LFW-2) starts where a new ticket would, else team-wide in the team in view.
                noteTarget={() => ({ projectId: start().project ?? null, teamId: activeTeamId() ?? null })}
                onNewTicket={canMake() && can('ticket:write') ? () => setCreatingTicket(true) : undefined}
            />
            <Show when={creatingTicket() && canMake()}>
                <NewTicketDialog projectId={start().project} teamId={start().team} onClose={() => setCreatingTicket(false)} />
            </Show>
            <Show when={documentAsk()}>
                {(ask) => <NewDocumentDialog aspectTypeId={ask().aspectTypeId} focus={ask().focus} onClose={closeDocumentAsk} />}
            </Show>
            <Show when={helping()}>
                <ShortcutHelp onClose={() => setHelping(false)} />
            </Show>
            <Show when={making() && canMake()}>
                <NewHierarchyDialog
                    kind={making()!}
                    projectId={start().project}
                    teamId={start().team}
                    onCreated={(row) => navigate(`${KINDS[making()!].path}/${row.id}`)}
                    onClose={() => setMaking(null)}
                />
            </Show>
            <Show when={makingContext() === 'team'}>
                <NewContextDialog
                    kind="team"
                    workspaceId={activeTeam()?.workspace_id ?? session.me?.workspace_id ?? ''}
                    onCreated={(id) => navigate(teamWasFirst ? '/' : `/teams/${id}`)}
                    onClose={() => setMakingContext(null)}
                />
            </Show>
            <Show when={joining()}>
                <JoinTeamDialog onClose={() => setJoining(false)} />
            </Show>
            <Show when={makingContext() === 'project' && (activeTeam() || allTeams())}>
                <NewContextDialog
                    kind="project"
                    teamId={activeTeam()?.id ?? null}
                    onCreated={(id) => navigate(`/projects/${id}`)}
                    onClose={() => setMakingContext(null)}
                />
            </Show>
            <Show when={confirmingLogout()}>
                <LogoutConfirm
                    unsynced={unsyncedCount()}
                    onConfirm={() => void leave()}
                    onCancel={() => setConfirmingLogout(false)}
                    onSynced={() => {
                        setConfirmingLogout(false)
                        setLogoutNote("Everything is synced. You're still signed in.")
                    }}
                />
            </Show>
            <div class="visually-hidden" aria-live="polite">
                {logoutNote()}
            </div>
        </RequireAuth>
    )
}
