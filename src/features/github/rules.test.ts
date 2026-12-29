import { describe, expect, it } from 'vitest'

import type { RuleBody } from './api'
import { editRule, moveRule, newRule, outcomeOf, problemOf, removeRule, repoError, sameRules, sentenceOf, toBody, toDrafts, triggerLabel } from './rules'

const rule = (extra: Partial<RuleBody> = {}): RuleBody => ({
    trigger: 'pull_merged',
    from: 'earlier',
    from_status_ids: [],
    closing_only: false,
    repo: '',
    to_status_id: 's1',
    enabled: true,
    ...extra,
})

describe('editing rules', () => {
    it('moves, removes and edits by key, and knows when nothing is left to save', () => {
        const start = toDrafts([rule(), rule({ trigger: 'landed' })])
        const [a, b] = start
        expect(moveRule(start, b.key, 0).map((r) => r.trigger)).toEqual(['landed', 'pull_merged'])
        expect(removeRule(start, a.key)).toEqual([b])
        expect(sameRules(start, editRule(start, a.key, { enabled: false }))).toBe(false)
        expect(sameRules(start, moveRule(moveRule(start, b.key, 0), b.key, 1))).toBe(true)
    })

    it('does not count the order statuses were ticked in, or ones a rule no longer uses', () => {
        const listed = toDrafts([rule({ from: 'listed', from_status_ids: ['s1', 's2'] })])
        expect(sameRules(listed, editRule(listed, listed[0].key, { from_status_ids: ['s2', 's1'] }))).toBe(true)
        const any = toDrafts([rule({ from: 'any' })])
        expect(sameRules(any, editRule(any, any[0].key, { from_status_ids: ['s1'] }))).toBe(true)
    })

    it('sends no status the team has lost, and a trimmed repository', () => {
        const drafts = toDrafts([rule({ from: 'listed', from_status_ids: ['s1', 'gone'], to_status_id: 'gone', repo: ' me/app ' })])
        expect(toBody(drafts, ['s1'])).toEqual([rule({ from: 'listed', from_status_ids: ['s1'], to_status_id: null, repo: 'me/app' })])
    })
})

it('says why a rule cannot act', () => {
    const problem = (extra: Partial<RuleBody>) => problemOf(rule(extra), ['s1'], ['pull_merged'])
    expect(problem({})).toBeUndefined()
    expect(problem({ to_status_id: null })).toMatch(/choose the status/)
    expect(problem({ to_status_id: 'gone' })).toMatch(/choose the status/)
    expect(problem({ from: 'listed', from_status_ids: ['gone'] })).toMatch(/at least one/)
    expect(problem({ trigger: 'other' })).toMatch(/does not know/)
    expect(problemOf(newRule('pull_merged'), ['s1'], ['pull_merged'])).toMatch(/choose the status/)
})

it('says the whole rule as a sentence, and says when a ticket goes back', () => {
    const statuses = ['To Do', 'In Progress', 'In Review', 'Done'].map((name, i) => ({ id: `s${i}`, name }))
    const say = (extra: Partial<RuleBody>) => sentenceOf(rule(extra), statuses)
    expect(say({ trigger: 'branch_pushed', from: 'listed', from_status_ids: ['s0'] })).toBe('When a new branch is pushed, the ticket moves from To Do to In Progress.')
    expect(say({ trigger: 'ci_failed', from: 'listed', from_status_ids: ['s3', 's2'] })).toBe('When CI fails, the ticket moves back from In Review or Done to In Progress.')
    expect(say({ to_status_id: 's3' })).toBe('When a pull request is merged, the ticket moves to Done, unless it is already there or further along.')
    expect(say({ from: 'any', repo: 'me/app' })).toBe('When a pull request is merged, the ticket moves to In Progress from any status, even a later one. Only in me/app.')
    expect(say({ to_status_id: null })).toBeUndefined()
    expect(say({ from: 'listed' })).toBeUndefined()
})

it('takes owner/name or nothing for a repository', () => {
    expect(repoError(' ')).toBeUndefined()
    expect(repoError('Will.b/Laminar_Flow-Web')).toBeUndefined()
    for (const bad of ['app', 'https://github.com/me/app', 'me/app/x', 'me /app']) expect(repoError(bad)).toBeDefined()
})

it('names an event it has never heard of', () => {
    expect(triggerLabel('pull_merged')).toBe('Pull request merged')
    expect(triggerLabel('release_published')).toBe('Release published')
})

it('says what the log says', () => {
    const entry = { from_status: 'Doing', to_status: 'Done', reason: null }
    expect(outcomeOf({ ...entry, outcome: 'moved' })).toBe('Moved from Doing to Done')
    expect(outcomeOf({ ...entry, outcome: 'would_move', from_status: null })).toBe('Would have moved to Done')
    expect(outcomeOf({ ...entry, outcome: 'not_moved', reason: 'No rule fits.' })).toBe('Not moved: No rule fits.')
})
