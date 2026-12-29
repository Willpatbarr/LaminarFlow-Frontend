import type { LogEntry, RuleBody } from './api'

/*
┌─ github ────────────────────────────────────────
│  a team's GitHub rules while they are being edited: plain rows, no Solid
├─ out ───────────────────────────────────────────
│      RuleDraft            a rule with a key for the screen
│      toDrafts, toBody     from and to the API's list
│      sameRules            is anything left to save
│      newRule · editRule · removeRule · moveRule
│      problemOf            why a rule cannot act, or undefined
│      repoError            why a repository is not one
│      triggerLabel         "Pull request merged", for the log
│      whenLabel            "A pull request is merged", for the picker
│      sentenceOf           the whole rule, as one would say it
│      outcomeOf            what the log says happened, in words
*/

export type RuleDraft = RuleBody & { key: string }

// The server sends the list of triggers and what each means, and may know more than this
// client: a name that is not here is shown as it is written, with spaces.
const LABELS: Record<string, string> = {
    branch_pushed: 'Branch pushed',
    pull_opened: 'Pull request opened',
    pull_approved: 'Pull request approved',
    pull_merged: 'Pull request merged',
    pull_closed: 'Pull request closed without merging',
    landed: 'Commit landed on the main branch',
    ci_failed: 'CI failed',
    ci_passed: 'CI passed',
}

export function triggerLabel(name: string): string {
    const words = name.replaceAll('_', ' ')
    return LABELS[name] ?? words.charAt(0).toUpperCase() + words.slice(1)
}

const WHEN: Record<string, string> = {
    branch_pushed: 'A new branch is pushed',
    pull_opened: 'A pull request is opened',
    pull_approved: 'A pull request is approved',
    pull_merged: 'A pull request is merged',
    pull_closed: 'A pull request is closed without merging',
    landed: 'A commit lands on the main branch',
    ci_failed: 'CI fails',
    ci_passed: 'CI passes',
}

export const whenLabel = (name: string): string => WHEN[name] ?? triggerLabel(name)

const either = (names: string[]) => (names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} or ${names.at(-1)}`)

/** What the rule does, in one or two sentences. `statuses` in the team's order. Nothing
 *  while it lacks something: `problemOf` says what. */
export function sentenceOf(rule: RuleBody, statuses: { id: string; name: string }[]): string | undefined {
    const to = statuses.findIndex((status) => status.id === rule.to_status_id)
    if (to < 0) return undefined
    const target = statuses[to].name
    const event = whenLabel(rule.trigger)
    // An event only the server knows has a name and no sentence. "CI" keeps its capitals.
    const when = WHEN[rule.trigger] ? `When ${event.replace(/^A /, 'a ')}` : `On “${event}”`

    let move = `the ticket moves to ${target}, unless it is already there or further along`
    if (rule.from === 'any') move = `the ticket moves to ${target} from any status, even a later one`
    if (rule.from === 'listed') {
        const from = statuses.map((status, index) => ({ ...status, index })).filter((status) => rule.from_status_ids.includes(status.id))
        if (from.length === 0) return undefined
        const back = from.every((status) => status.index > to)
        move = `the ticket moves ${back ? 'back ' : ''}from ${either(from.map((status) => status.name))} to ${target}`
    }

    const only = [rule.closing_only && 'if it says “Fixes”, “Closes” or “Resolves” and the ticket ID', rule.repo.trim() && `in ${rule.repo.trim()}`]
    const limits = only.filter(Boolean).join(', and ')
    return `${when}, ${move}.${limits ? ` Only ${limits}.` : ''}`
}

let made = 0
const nextKey = () => `rule-${(made += 1)}`

const bodyOf = (rule: RuleBody): RuleBody => ({
    trigger: rule.trigger,
    from: rule.from,
    from_status_ids: rule.from === 'listed' ? [...rule.from_status_ids] : [],
    closing_only: rule.closing_only,
    repo: rule.repo.trim(),
    to_status_id: rule.to_status_id,
    enabled: rule.enabled,
})

export const toDrafts = (rules: RuleBody[]): RuleDraft[] => rules.map((rule) => ({ ...bodyOf(rule), key: nextKey() }))

/** What to send. A status the team no longer has is left out, as the server itself does
 *  when one is deleted; the rule then says what it needs (`problemOf`). */
export const toBody = (drafts: RuleDraft[], statusIds: string[]): RuleBody[] =>
    drafts.map((draft) => {
        const rule = bodyOf(draft)
        return {
            ...rule,
            from_status_ids: rule.from_status_ids.filter((id) => statusIds.includes(id)),
            to_status_id: rule.to_status_id && statusIds.includes(rule.to_status_id) ? rule.to_status_id : null,
        }
    })

export function sameRules(a: RuleDraft[], b: RuleDraft[]): boolean {
    const plain = (rules: RuleDraft[]) =>
        JSON.stringify(rules.map((rule) => ({ ...bodyOf(rule), from_status_ids: bodyOf(rule).from_status_ids.toSorted() })))
    return plain(a) === plain(b)
}

export const newRule = (trigger: string): RuleDraft => ({
    key: nextKey(),
    trigger,
    from: 'earlier',
    from_status_ids: [],
    closing_only: false,
    repo: '',
    to_status_id: null,
    enabled: true,
})

export const editRule = (drafts: RuleDraft[], key: string, change: Partial<RuleBody>) =>
    drafts.map((rule) => (rule.key === key ? { ...rule, ...change } : rule))

export const removeRule = (drafts: RuleDraft[], key: string) => drafts.filter((rule) => rule.key !== key)

/** Puts a rule at index `to` (clamped). */
export function moveRule(drafts: RuleDraft[], key: string, to: number): RuleDraft[] {
    const moved = drafts.find((rule) => rule.key === key)
    if (!moved) return drafts
    const rest = removeRule(drafts, key)
    rest.splice(Math.max(0, Math.min(to, rest.length)), 0, moved)
    return rest
}

export function problemOf(rule: RuleBody, statusIds: string[], triggers: string[]): string | undefined {
    if (!triggers.includes(rule.trigger)) return 'This server does not know this event. Choose another.'
    if (!rule.to_status_id || !statusIds.includes(rule.to_status_id)) return 'Does nothing yet: choose the status to move the ticket to.'
    if (rule.from === 'listed' && !rule.from_status_ids.some((id) => statusIds.includes(id))) {
        return 'Does nothing yet: choose at least one status to move it from.'
    }
    return undefined
}

/** A name that is not owner/name would match no repository, silently. */
export function repoError(repo: string): string | undefined {
    const text = repo.trim()
    return text === '' || /^[\w.-]+\/[\w.-]+$/.test(text) ? undefined : 'Write it as owner/name, or leave it empty.'
}

export function outcomeOf(entry: Pick<LogEntry, 'outcome' | 'from_status' | 'to_status' | 'reason'>): string {
    const path = `${entry.from_status ? `from ${entry.from_status} ` : ''}to ${entry.to_status ?? 'a deleted status'}`
    if (entry.outcome === 'moved') return `Moved ${path}`
    if (entry.outcome === 'would_move') return `Would have moved ${path}`
    return entry.reason ? `Not moved: ${entry.reason}` : 'Not moved'
}
