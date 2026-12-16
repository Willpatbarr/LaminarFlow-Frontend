/*
┌─ context ───────────────────────────────────────
│  rules: the remembered team-and-project pick (LFW-3). Plain functions, no Solid, no DOM,
│  no storage, so the Swift app (LFS-11) can copy them one for one, tests included.
├─ out ───────────────────────────────────────────
│      ALL_TEAMS, Pick, NO_PICK, CONTEXT_PAGES, TEAM_PARAM, PROJECT_PARAM, NO_PROJECT
│      offersAllTeams, teamChoices, projectGroups          what the pickers list
│      settlePick                                          a stored pick made true again
│      pickOfAddress, statesContext, addressWithPick       the pick <-> the address
│      prefilledSearch, addressForTeamChange               when and where the address follows the pick
│      scopeProjects, scopeTeams, ticketInScope, documentTeam, documentInScope   what a page shows
│      formPrefill                                         what a "new …" form starts on
│      statusGroup                                         grouping by status across teams
├─ example ───────────────────────────────────────
│      settlePick({ team: 'all', project: null }, [oneTeam], …)  →  { team: oneTeam.id, project: null }
│      prefilledSearch('/documents', '', { team: 't-1', project: null })  →  '?team=t-1'
*/
//
// THE RULES, IN WORDS
//
//  1. One pick per account: a team, or All teams, and within a team a project or none.
//     A project always carries its own team. All teams has no project.
//  2. All teams is offered only to an account in more than one team. With one team the
//     pick is that team.
//  3. A pick is checked against the teams and projects the person can see now. A project
//     that is gone (deleted, or its team left) is dropped and its team kept; a team that
//     is gone becomes All teams (or the only team). Renames change nothing: the pick holds
//     ids, and names are read fresh.
//  4. The list pages (Tickets, Documents, Epics, Sprints, Milestones, Views) keep their
//     team and project in the address: `team=<id>|all` and `project=<id>`. An address that
//     names either is explicit and wins; what it leaves out means "all" (no team: All
//     teams; no project: every project of the team). An address that names neither is
//     filled in from the pick, replacing the entry (no extra Back step).
//  5. What the address says becomes the pick, and so does opening a team (/teams/:id) or a
//     project (/projects/:id, a board of it). Opening one ticket or document does not: an
//     item is not a choice of context. The dashboard always shows every team.
//  6. A page shows the pick's scope: a project's things; a team's things from all its
//     projects; with All teams, everything.
//  7. Documents: with a team picked, the team's documents are those filed under the team
//     and those in its projects. A document filed under neither shows under All teams, and
//     under the team of an account that has only one.
//  8. Forms start on the pick: its project, or the scope's only project. With no project
//     (a team with several, or All teams) the form asks, team first, then project.
//  9. Statuses belong to a team, so two teams' "In progress" are two statuses. Grouped by
//     status across teams, each team's statuses are their own groups, named
//     "In progress · Team", in team order and then board order.

/** The pick that means every team. Never a real id: ids are UUIDs. */
export const ALL_TEAMS = 'all'

export type Pick = {
    /** A team id, ALL_TEAMS, or null before anything is known (no teams, nothing stored). */
    team: string | null
    /** A project of `team`, or null. */
    project: string | null
}

export const NO_PICK: Pick = { team: null, project: null }

export type TeamLike = { id: string; name: string }
export type ProjectLike = { id: string; team_id: string; name: string }
export type DocLike = { team_id: string | null; project_id: string | null }

export const TEAM_PARAM = 'team'
export const PROJECT_PARAM = 'project'
/** Documents only: `project=none` is the team-wide documents (no project). */
export const NO_PROJECT = 'none'

/** The pages whose address carries the team and project. */
export const CONTEXT_PAGES = ['/tickets', '/documents', '/epics', '/sprints', '/milestones', '/views'] as const

const byName = <T extends { name: string }>(a: T, b: T) => a.name.localeCompare(b.name) || 0

// ── what the pickers list ──────────────────────────────────────────────────────────

export function offersAllTeams(teams: readonly TeamLike[]): boolean {
    return teams.length > 1
}

/** The team picker's entries: All teams first when offered, then the teams by name. */
export function teamChoices(teams: readonly TeamLike[]): { value: string; label: string }[] {
    const named = teams.toSorted(byName).map((team) => ({ value: team.id, label: team.name }))
    return offersAllTeams(teams) ? [{ value: ALL_TEAMS, label: 'All teams' }, ...named] : named
}

/** Teams by name, each with its projects by name: the project picker's two levels, and
 *  the sidebar's grouping under All teams. A team with no project is still listed. */
export function projectGroups<T extends TeamLike, P extends ProjectLike>(
    teams: readonly T[],
    projects: readonly P[],
): { team: T; projects: P[] }[] {
    return teams.toSorted(byName).map((team) => ({
        team,
        projects: projects.filter((project) => project.team_id === team.id).toSorted(byName),
    }))
}

// ── keeping the pick true ──────────────────────────────────────────────────────────

/** The pick as it can be shown now (rule 3). Run whenever teams or projects change. */
export function settlePick(pick: Pick, teams: readonly TeamLike[], projects: readonly ProjectLike[]): Pick {
    if (teams.length === 0) return NO_PICK
    const visible = (id: string | null) => id !== null && teams.some((team) => team.id === id)
    const project = projects.find((candidate) => candidate.id === pick.project)
    if (project && visible(project.team_id)) return { team: project.team_id, project: project.id }
    if (visible(pick.team)) return { team: pick.team, project: null }
    const fallback = offersAllTeams(teams) ? ALL_TEAMS : teams[0].id
    return { team: fallback, project: null }
}

export function samePick(a: Pick, b: Pick): boolean {
    return a.team === b.team && a.project === b.project
}

// ── the pick and the address ───────────────────────────────────────────────────────

const isContextPage = (pathname: string) => (CONTEXT_PAGES as readonly string[]).includes(pathname)

/** Whether a list page's query names its team or project (rule 4). */
export function statesContext(search: string): boolean {
    const params = new URLSearchParams(search)
    return params.has(TEAM_PARAM) || params.has(PROJECT_PARAM)
}

/** The pick an address states, or null when it states none (rule 5). `boardProject` turns
 *  a board id into its project id. Not settled: the caller settles it. */
export function pickOfAddress(
    pathname: string,
    search: string,
    projects: readonly ProjectLike[],
    boardProject: (boardId: string) => string | undefined = () => undefined,
): Pick | null {
    const segment = (prefix: string) => {
        const match = new RegExp(`^/${prefix}/([^/]+)`).exec(pathname)
        return match ? decodeURIComponent(match[1]) : null
    }
    const team = segment('teams')
    if (team) return { team, project: null }
    const projectId = segment('projects') ?? (segment('boards') ? (boardProject(segment('boards')!) ?? null) : null)
    if (projectId) {
        const project = projects.find((candidate) => candidate.id === projectId)
        return project ? { team: project.team_id, project: project.id } : null
    }
    if (!isContextPage(pathname) || !statesContext(search)) return null
    const params = new URLSearchParams(search)
    const named = params.get(PROJECT_PARAM)
    const project = named && named !== NO_PROJECT ? projects.find((candidate) => candidate.id === named) : undefined
    if (project) return { team: project.team_id, project: project.id }
    // A project this account cannot see (yet) is kept for settlePick to judge.
    return { team: params.get(TEAM_PARAM) || ALL_TEAMS, project: named && named !== NO_PROJECT ? named : null }
}

/** The query with the pick written in: `team` always, `project` when there is one.
 *  Other params stay. `project=none` (Documents' team-wide filter) is kept when the pick
 *  has no project, since it is the page's own filter, not the pick. */
export function addressWithPick(search: string, pick: Pick): string {
    const params = new URLSearchParams(search)
    if (pick.team === null) params.delete(TEAM_PARAM)
    else params.set(TEAM_PARAM, pick.team)
    if (pick.project) params.set(PROJECT_PARAM, pick.project)
    else if (params.get(PROJECT_PARAM) !== NO_PROJECT || pick.team === null) params.delete(PROJECT_PARAM)
    const query = params.toString()
    return query ? `?${query}` : ''
}

/** The query a list page should be replaced with, or null to leave it (rule 4): only a
 *  list page whose address names no team and no project, and only once there is a pick. */
export function prefilledSearch(pathname: string, search: string, pick: Pick): string | null {
    if (!isContextPage(pathname) || statesContext(search) || pick.team === null) return null
    return addressWithPick(search, pick)
}

/** Where to go when the sidebar's team picker changes, or null to stay. A list page keeps
 *  its place with the new team; a page that names a team or project (which would put the
 *  old pick back) goes to the new team's page, or to Tickets for All teams; elsewhere a
 *  team opens its page and All teams stays (the dashboard, a ticket, settings). */
export function addressForTeamChange(pathname: string, search: string, team: string): string | null {
    if (isContextPage(pathname)) return `${pathname}${addressWithPick(search, { team, project: null })}`
    const named = /^\/(teams|projects|boards)\//.test(pathname)
    if (team === ALL_TEAMS) return named ? `/tickets${addressWithPick('', { team, project: null })}` : null
    return `/teams/${encodeURIComponent(team)}`
}

// ── what a page shows ──────────────────────────────────────────────────────────────

/** The projects a page shows for the pick (rule 6). */
export function scopeProjects<P extends ProjectLike>(pick: Pick, projects: readonly P[]): P[] {
    if (pick.project) return projects.filter((project) => project.id === pick.project)
    if (pick.team && pick.team !== ALL_TEAMS) return projects.filter((project) => project.team_id === pick.team)
    return [...projects]
}

/** The teams a page shows for the pick. */
export function scopeTeams<T extends TeamLike>(pick: Pick, teams: readonly T[]): T[] {
    return pick.team && pick.team !== ALL_TEAMS ? teams.filter((team) => team.id === pick.team) : [...teams]
}

export function ticketInScope(ticket: { project_id: string }, pick: Pick, projects: readonly ProjectLike[]): boolean {
    return scopeProjects(pick, projects).some((project) => project.id === ticket.project_id)
}

/** The team a document belongs to: its own, else its project's; null when neither is known. */
export function documentTeam(doc: DocLike, projects: readonly ProjectLike[]): string | null {
    return doc.team_id ?? projects.find((project) => project.id === doc.project_id)?.team_id ?? null
}

/** Whether Documents shows this document for the pick (rule 7). */
export function documentInScope(
    doc: DocLike,
    pick: Pick,
    teams: readonly TeamLike[],
    projects: readonly ProjectLike[],
): boolean {
    if (pick.project) return doc.project_id === pick.project
    if (pick.team === null || pick.team === ALL_TEAMS) return true
    const team = documentTeam(doc, projects)
    return team === pick.team || (team === null && teams.length === 1)
}

// ── forms ──────────────────────────────────────────────────────────────────────────

/** What a "new …" form starts on (rule 8): a project, and the team its project list opens
 *  on. Both null with All teams: the form asks from the top. */
export function formPrefill(pick: Pick, projects: readonly ProjectLike[]): { team: string | null; project: string | null } {
    if (pick.team === null || pick.team === ALL_TEAMS) {
        const only = projects.length === 1 ? projects[0] : undefined
        return only ? { team: only.team_id, project: only.id } : { team: null, project: null }
    }
    if (pick.project) return { team: pick.team, project: pick.project }
    const inTeam = projects.filter((project) => project.team_id === pick.team)
    return { team: pick.team, project: inTeam.length === 1 ? inTeam[0].id : null }
}

// ── grouping by status ─────────────────────────────────────────────────────────────

/** A status group's title and sort order (rule 9). `teamsShown` is how many teams the
 *  list spans: with one, the title is the status's own name. */
export function statusGroup(
    status: { name: string; position: number; team_id: string },
    teams: readonly TeamLike[],
    teamsShown: number,
): { title: string; order: [string, number] } {
    const team = teams.find((candidate) => candidate.id === status.team_id)
    if (teamsShown <= 1) return { title: status.name, order: ['', status.position] }
    return { title: `${status.name} · ${team?.name ?? 'Another team'}`, order: [team?.name ?? '￿', status.position] }
}
