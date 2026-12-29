import { api } from '@/api/client'
import { classify } from '@/api/errors'
import type { components } from '@/api/schema'

/*
┌─ github ────────────────────────────────────────
│  a team's GitHub rules, what they did, and what GitHub has on its tickets
├─ out ───────────────────────────────────────────
│      readRules(teamId)                       GET /teams/{id}/github-rules
│      saveRules(teamId, version, mode, rules) PUT /teams/{id}/github-rules
│      readLog(teamId)                         GET /teams/{id}/github-log
│      readTicketStatus(ticketId)              GET /tickets/{id}/github
│      readProjectStatus(projectId)            GET /projects/{id}/github
│      Result                                  { ok, data } or why not
*/

type Schemas = components['schemas']
export type Rules = Omit<Schemas['GithubRulesOutputBody'], '$schema'>
export type RuleBody = Schemas['GithubRuleBody']
export type Mode = Rules['mode']
export type LogEntry = Schemas['GithubLogBody']
export type TicketStatus = Omit<Schemas['TicketGitHubOutputBody'], '$schema'>
export type CI = TicketStatus['ci']
export type Link = Schemas['GithubLinkBody']
export type Run = Schemas['GithubRunBody']
export type Pull = Schemas['GithubPullBody']
export type Summary = Schemas['GithubSummaryBody']

export type Result<T> =
    | { ok: true; data: T }
    /** stale: saved by someone else since they were read; refused: `message` says why. */
    | { ok: false; reason: 'stale' | 'refused' | 'offline' | 'server'; message?: string }

type Problem = { errors?: { location?: string; message?: string }[] | null } | undefined

function failure(response: Response, error: unknown): Extract<Result<never>, { ok: false }> {
    const kind = classify(response)
    if (kind === 'conflict') return { ok: false, reason: 'stale' }
    if (kind === 'network') return { ok: false, reason: 'offline' }
    if (kind === 'validation') {
        const first = (error as Problem)?.errors?.[0]
        // `body.rules[1].to_status_id`: the person counts from one.
        const index = /rules\[(\d+)\]/.exec(first?.location ?? '')?.[1]
        const where = index === undefined ? '' : `rule ${Number(index) + 1}: `
        return { ok: false, reason: 'refused', message: first?.message && `Not saved: ${where}${first.message}.` }
    }
    return { ok: false, reason: 'server' }
}

async function ask<T>(call: () => Promise<{ data?: T; error?: unknown; response: Response }>): Promise<Result<T>> {
    try {
        const { data, error, response } = await call()
        return data === undefined ? failure(response, error) : { ok: true, data }
    } catch {
        return { ok: false, reason: 'offline' }
    }
}

export const readRules = (teamId: string): Promise<Result<Rules>> =>
    ask(() => api.GET('/api/v1/teams/{id}/github-rules', { params: { path: { id: teamId } } }))

export const saveRules = (teamId: string, version: number, mode: Mode, rules: RuleBody[]): Promise<Result<Rules>> =>
    ask(() => api.PUT('/api/v1/teams/{id}/github-rules', { params: { path: { id: teamId } }, body: { version, mode, rules } }))

export const readLog = (teamId: string): Promise<Result<{ items: LogEntry[] }>> =>
    ask(() => api.GET('/api/v1/teams/{id}/github-log', { params: { path: { id: teamId }, query: { limit: 20 } } }))

export const readTicketStatus = (ticketId: string): Promise<Result<TicketStatus>> =>
    ask(() => api.GET('/api/v1/tickets/{id}/github', { params: { path: { id: ticketId } } }))

export const readProjectStatus = (projectId: string): Promise<Result<{ items: Summary[] }>> =>
    ask(() => api.GET('/api/v1/projects/{id}/github', { params: { path: { id: projectId } } }))
