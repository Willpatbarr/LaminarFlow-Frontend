import { describe, expect, it } from 'vitest'

import type { Milestone, Status, Ticket } from '@/sync'

import { columns } from './components/Dashboard'
import { currentMilestone, firstStatus, linkUrl, nextHue, tallies, ticketsIn } from './facts'

// What the pieces say: the Swift app's DashboardTests ("What pieces say"), case for case.

const statuses: Status[] = [
    { id: 'todo', team_id: 't', name: 'To Do', color: 'slate', position: 0, category: 'not_started', version: 1 },
    { id: 'doing', team_id: 't', name: 'In Progress', color: 'blue', position: 1, category: 'in_progress', version: 1 },
    { id: 'done', team_id: 't', name: 'Done', color: 'green', position: 2, category: 'done', version: 1 },
]

type Row = Pick<Ticket, 'id' | 'status_id' | 'milestone_id' | 'position'>
const ticket = (id: string, status: string | null, milestone: string | null = null, position = 0): Row => ({
    id,
    status_id: status,
    milestone_id: milestone,
    position,
})

const milestone = (id: string, date: string | null = null): Milestone => ({ id, project_id: 'p', name: id, description: '', target_date: date, version: 1 })

describe('what pieces say', () => {
    it('counts tickets with no status under No status, first', () => {
        const all = tallies(statuses, [ticket('a', null), ticket('b', null), ticket('c', 'done')])
        expect(all.map((tally) => tally.name)).toEqual(['No status', 'To Do', 'In Progress', 'Done'])
        expect(all.map((tally) => tally.count)).toEqual([2, 0, 0, 1])
        expect(all.map((tally) => tally.active)).toEqual([false, false, true, true])
        expect(tallies(statuses, []).map((tally) => tally.name)).toEqual(['To Do', 'In Progress', 'Done'])
    })

    it('lists a status in board order', () => {
        const rows = [ticket('c', 'todo', null, 2), ticket('b', 'todo', null, 1), ticket('a', 'todo', null, 1), ticket('x', 'done')]
        expect(ticketsIn(rows, 'todo').map((row) => row.id)).toEqual(['a', 'b', 'c'])
    })

    it('takes the milestone due first as current, then the one being worked on', () => {
        const rows = [
            ticket('1', 'todo', 'far'),
            ticket('2', 'todo', 'near'),
            ticket('3', 'done', 'finished'),
            ticket('4', 'todo', 'waiting'),
            ticket('5', 'doing', 'underway'),
        ]
        const current = (all: Milestone[]) => currentMilestone(all, rows, statuses)?.id ?? null
        expect(current([milestone('far', '2027-01-01'), milestone('near', '2026-12-20'), milestone('underway')])).toBe('near')
        expect(current([milestone('waiting'), milestone('underway'), milestone('empty')])).toBe('underway')
        expect(current([milestone('finished', '2026-01-01'), milestone('empty')])).toBe('empty')
        expect(current([milestone('finished')])).toBe('finished')
        expect(current([])).toBeNull()
    })

    it('starts a count or list on the first status with unfinished tickets', () => {
        expect(firstStatus(statuses, [ticket('a', 'done'), ticket('b', 'doing')])).toBe('doing')
        expect(firstStatus(statuses, [ticket('a', 'done'), ticket('b', null)])).toBeNull()
        expect(firstStatus(statuses, [])).toBe('todo')
        expect(firstStatus([], [])).toBeNull()
    })

    it('gives neighbours different colours', () => {
        const used: string[] = []
        for (let i = 0; i < 8; i++) used.push(nextHue(used))
        expect(new Set(used).size).toBe(8)
        expect(used[0]).toBe('teal')
    })

    it('takes web addresses and the sibling apps’ links, and nothing else', () => {
        expect(linkUrl('example.com/a')).toBe('https://example.com/a')
        expect(linkUrl(' https://example.com ')).toBe('https://example.com')
        expect(linkUrl('http://localhost:5173')).toBe('http://localhost:5173')
        expect(linkUrl('laminarview://open?path=/tmp')).not.toBeNull()
        for (const bad of ['', 'hello', 'two words.com', 'file:///etc/passwd', 'javascript:alert(1)', 'shortcuts://run']) {
            expect(linkUrl(bad), bad).toBeNull()
        }
    })

    it('fits the boxes to the page', () => {
        expect(columns(1408)).toBe(4)
        expect(columns(968)).toBe(3)
        expect(columns(358)).toBe(1)
        expect(columns(0)).toBe(1)
    })
})
