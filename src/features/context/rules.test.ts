import { describe, expect, it } from 'vitest'

import {
    addressForTeamChange,
    addressWithPick,
    ALL_TEAMS,
    documentInScope,
    formPrefill,
    NO_PICK,
    offersAllTeams,
    pickOfAddress,
    prefilledSearch,
    projectGroups,
    scopeProjects,
    settlePick,
    statesContext,
    statusGroup,
    teamChoices,
    ticketInScope,
} from './rules'

// Two teams, each with projects; written so the Swift side can copy the cases as they are.
const red = { id: 't-red', name: 'Red' }
const blue = { id: 't-blue', name: 'Blue' }
const teams = [red, blue]
const apple = { id: 'p-apple', team_id: 't-red', name: 'Apple' }
const cherry = { id: 'p-cherry', team_id: 't-red', name: 'Cherry' }
const sky = { id: 'p-sky', team_id: 't-blue', name: 'Sky' }
const projects = [cherry, apple, sky]

describe('rule 2: All teams only with more than one team', () => {
    it('offers it for two teams, not one', () => {
        expect(offersAllTeams(teams)).toBe(true)
        expect(offersAllTeams([red])).toBe(false)
        expect(teamChoices(teams).map((c) => c.label)).toEqual(['All teams', 'Blue', 'Red'])
        expect(teamChoices([red]).map((c) => c.label)).toEqual(['Red'])
    })

    it('lists teams by name with their projects by name, empty teams too', () => {
        const groups = projectGroups([...teams, { id: 't-empty', name: 'Amber' }], projects)
        expect(groups.map((g) => [g.team.name, g.projects.map((p) => p.name)])).toEqual([
            ['Amber', []],
            ['Blue', ['Sky']],
            ['Red', ['Apple', 'Cherry']],
        ])
    })
})

describe('rule 3: settling a stored pick', () => {
    it('keeps a visible project and gives it its own team', () => {
        expect(settlePick({ team: 't-blue', project: 'p-apple' }, teams, projects)).toEqual({ team: 't-red', project: 'p-apple' })
        expect(settlePick({ team: ALL_TEAMS, project: 'p-sky' }, teams, projects)).toEqual({ team: 't-blue', project: 'p-sky' })
    })

    it('drops a deleted project and keeps its team', () => {
        expect(settlePick({ team: 't-red', project: 'p-gone' }, teams, projects)).toEqual({ team: 't-red', project: null })
    })

    it('turns a team that is gone into All teams, or the only team', () => {
        expect(settlePick({ team: 't-gone', project: null }, teams, projects)).toEqual({ team: ALL_TEAMS, project: null })
        expect(settlePick({ team: 't-gone', project: null }, [red], [apple])).toEqual({ team: 't-red', project: null })
    })

    it('drops a project whose team the person left', () => {
        expect(settlePick({ team: 't-blue', project: 'p-sky' }, [red], projects)).toEqual({ team: 't-red', project: null })
    })

    it('makes All teams the only team for a one-team account', () => {
        expect(settlePick({ team: ALL_TEAMS, project: null }, [red], [apple])).toEqual({ team: 't-red', project: null })
    })

    it('starts from nothing: All teams for several, the team for one, nothing for none', () => {
        expect(settlePick(NO_PICK, teams, projects)).toEqual({ team: ALL_TEAMS, project: null })
        expect(settlePick(NO_PICK, [red], [apple])).toEqual({ team: 't-red', project: null })
        expect(settlePick({ team: 't-red', project: null }, [], [])).toEqual(NO_PICK)
    })

    it('ignores renames: ids are kept, names are not', () => {
        const renamed = [{ ...red, name: 'Crimson' }, blue]
        expect(settlePick({ team: 't-red', project: 'p-apple' }, renamed, projects)).toEqual({ team: 't-red', project: 'p-apple' })
    })
})

describe('rules 4 and 5: the address', () => {
    it('says whether a list page names its context', () => {
        expect(statesContext('')).toBe(false)
        expect(statesContext('?filter=x')).toBe(false)
        expect(statesContext('?team=all')).toBe(true)
        expect(statesContext('?project=none')).toBe(true)
    })

    it('reads a team, a project or All teams from a list page', () => {
        expect(pickOfAddress('/tickets', '?team=t-red', projects)).toEqual({ team: 't-red', project: null })
        expect(pickOfAddress('/tickets', '?team=all', projects)).toEqual({ team: ALL_TEAMS, project: null })
        expect(pickOfAddress('/epics', '?project=p-sky', projects)).toEqual({ team: 't-blue', project: 'p-sky' })
        // A project names its own team, whatever `team` says.
        expect(pickOfAddress('/epics', '?team=t-red&project=p-sky', projects)).toEqual({ team: 't-blue', project: 'p-sky' })
    })

    it('reads what is left out as "all"', () => {
        expect(pickOfAddress('/documents', '?project=none', projects)).toEqual({ team: ALL_TEAMS, project: null })
        expect(pickOfAddress('/documents', '?team=t-red&project=none', projects)).toEqual({ team: 't-red', project: null })
    })

    it('keeps an unknown project for settling to judge', () => {
        expect(pickOfAddress('/tickets', '?team=t-red&project=p-x', projects)).toEqual({ team: 't-red', project: 'p-x' })
    })

    it('reads a team page, a project page and a board', () => {
        expect(pickOfAddress('/teams/t-blue/settings', '', projects)).toEqual({ team: 't-blue', project: null })
        expect(pickOfAddress('/projects/p-apple/documents', '', projects)).toEqual({ team: 't-red', project: 'p-apple' })
        expect(pickOfAddress('/boards/b-1', '', projects, (id) => (id === 'b-1' ? 'p-sky' : undefined))).toEqual({
            team: 't-blue',
            project: 'p-sky',
        })
    })

    it('reads nothing from a page that names no context', () => {
        expect(pickOfAddress('/tickets', '?filter=x', projects)).toBeNull()
        expect(pickOfAddress('/tickets/abc', '', projects)).toBeNull()
        expect(pickOfAddress('/documents/abc', '', projects)).toBeNull()
        expect(pickOfAddress('/', '', projects)).toBeNull()
        expect(pickOfAddress('/reviews', '?team=t-red', projects)).toBeNull()
    })

    it('writes the pick in and keeps the page’s own params', () => {
        expect(addressWithPick('?filter=x', { team: 't-red', project: null })).toBe('?filter=x&team=t-red')
        expect(addressWithPick('', { team: 't-red', project: 'p-apple' })).toBe('?team=t-red&project=p-apple')
        expect(addressWithPick('?team=t-red&project=p-apple', { team: 't-blue', project: null })).toBe('?team=t-blue')
        // Documents' own "team-wide" filter is not the pick: it stays across a team change.
        expect(addressWithPick('?team=t-red&project=none', { team: 't-blue', project: null })).toBe('?team=t-blue&project=none')
    })

    it('fills in only a list page that names nothing, once there is a pick', () => {
        const pick = { team: 't-red', project: 'p-apple' }
        expect(prefilledSearch('/documents', '', pick)).toBe('?team=t-red&project=p-apple')
        expect(prefilledSearch('/tickets', '?group=epic', pick)).toBe('?group=epic&team=t-red&project=p-apple')
        // Explicit wins: a shared link or a page's own filter is never overwritten.
        expect(prefilledSearch('/documents', '?team=t-blue', pick)).toBeNull()
        expect(prefilledSearch('/documents', '?project=none', pick)).toBeNull()
        expect(prefilledSearch('/tickets/abc', '', pick)).toBeNull()
        expect(prefilledSearch('/tickets', '', NO_PICK)).toBeNull()
    })

    it('follows a team change from the sidebar', () => {
        expect(addressForTeamChange('/documents', '?team=t-red&project=p-apple', 't-blue')).toBe('/documents?team=t-blue')
        expect(addressForTeamChange('/tickets', '?team=t-red', ALL_TEAMS)).toBe('/tickets?team=all')
        expect(addressForTeamChange('/projects/p-apple', '', 't-blue')).toBe('/teams/t-blue')
        expect(addressForTeamChange('/projects/p-apple', '', ALL_TEAMS)).toBe('/tickets?team=all')
        expect(addressForTeamChange('/', '', 't-blue')).toBe('/teams/t-blue')
        expect(addressForTeamChange('/', '', ALL_TEAMS)).toBeNull()
        expect(addressForTeamChange('/tickets/abc', '', ALL_TEAMS)).toBeNull()
    })
})

describe('rule 6: what a page shows', () => {
    it('a project, a team’s projects, or every project', () => {
        expect(scopeProjects({ team: 't-red', project: 'p-apple' }, projects).map((p) => p.id)).toEqual(['p-apple'])
        expect(scopeProjects({ team: 't-red', project: null }, projects).map((p) => p.id)).toEqual(['p-cherry', 'p-apple'])
        expect(scopeProjects({ team: ALL_TEAMS, project: null }, projects)).toHaveLength(3)
        expect(ticketInScope({ project_id: 'p-sky' }, { team: 't-red', project: null }, projects)).toBe(false)
        expect(ticketInScope({ project_id: 'p-sky' }, { team: ALL_TEAMS, project: null }, projects)).toBe(true)
    })
})

describe('rule 7: documents', () => {
    const teamDoc = { team_id: 't-red', project_id: null }
    const projectDoc = { team_id: null, project_id: 'p-apple' }
    const otherDoc = { team_id: null, project_id: 'p-sky' }
    const unfiled = { team_id: null, project_id: null }

    it('a team shows its own documents and its projects’', () => {
        const pick = { team: 't-red', project: null }
        expect(documentInScope(teamDoc, pick, teams, projects)).toBe(true)
        expect(documentInScope(projectDoc, pick, teams, projects)).toBe(true)
        expect(documentInScope(otherDoc, pick, teams, projects)).toBe(false)
    })

    it('a project shows only its own', () => {
        const pick = { team: 't-red', project: 'p-apple' }
        expect(documentInScope(projectDoc, pick, teams, projects)).toBe(true)
        expect(documentInScope(teamDoc, pick, teams, projects)).toBe(false)
    })

    it('a document filed under neither shows under All teams, and under a lone team', () => {
        expect(documentInScope(unfiled, { team: ALL_TEAMS, project: null }, teams, projects)).toBe(true)
        expect(documentInScope(unfiled, { team: 't-red', project: null }, teams, projects)).toBe(false)
        expect(documentInScope(unfiled, { team: 't-red', project: null }, [red], [apple, cherry])).toBe(true)
    })
})

describe('rule 8: forms', () => {
    it('start on the picked project', () => {
        expect(formPrefill({ team: 't-red', project: 'p-apple' }, projects)).toEqual({ team: 't-red', project: 'p-apple' })
    })

    it('open on the team and ask for the project when it has several', () => {
        expect(formPrefill({ team: 't-red', project: null }, projects)).toEqual({ team: 't-red', project: null })
        expect(formPrefill({ team: 't-blue', project: null }, projects)).toEqual({ team: 't-blue', project: 'p-sky' })
    })

    it('ask from the top with All teams, unless there is only one project at all', () => {
        expect(formPrefill({ team: ALL_TEAMS, project: null }, projects)).toEqual({ team: null, project: null })
        expect(formPrefill({ team: ALL_TEAMS, project: null }, [sky])).toEqual({ team: 't-blue', project: 'p-sky' })
    })
})

describe('rule 9: statuses across teams', () => {
    const redDoing = { name: 'In progress', position: 2, team_id: 't-red' }
    const blueDoing = { name: 'In progress', position: 1, team_id: 't-blue' }

    it('uses the plain name for one team', () => {
        expect(statusGroup(redDoing, teams, 1).title).toBe('In progress')
    })

    it('names the team and orders by team, then board order, for several', () => {
        expect(statusGroup(redDoing, teams, 2).title).toBe('In progress · Red')
        expect(statusGroup(blueDoing, teams, 2).title).toBe('In progress · Blue')
        expect(statusGroup(blueDoing, teams, 2).order).toEqual(['Blue', 1])
    })
})
