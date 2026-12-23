import { classify } from '@/api/errors'

/*
┌─ hierarchy ─────────────────────────────────────
│  a project's ticket id letters (MMA in MMA-12), as the Swift app's ProjectEditing (LFW-2)
├─ out ───────────────────────────────────────────
│      keyLetters      what is typed, kept to capitals, five at most
│      keyProblem      why these letters cannot be used, or undefined
│      suggestedKey    the letters the server would choose for a name
│      projectFailure  what a refused create, change or delete of a project says
│      KEY_HINT_NEW, KEY_HINT_EDIT   the line under the field
*/
// The server's rule (internal/project/key.go): 3 to 5 capital letters, unique within the
// workspace. Empty is not a problem: the server chooses for a new project, and one that has
// letters keeps them.

// The suggestion is a hint: the server checks the whole workspace, which can hold projects
// this account cannot see, so it may pick other letters.
export const KEY_HINT_NEW = '3 to 5 letters, different for every project. Leave them empty and the server picks, usually the ones shown.'
export const KEY_HINT_EDIT =
    "3 to 5 letters, different for every project. Changing them renames this project's tickets; the numbers stay."
export const KEY_TAKEN = 'Another project in this workspace already uses those letters. Choose different ones.'

/** Capitals only, five at most: what the field keeps of what is typed. */
export function keyLetters(typed: string): string {
    return typed
        .toUpperCase()
        .replace(/[^A-Z]/g, '')
        .slice(0, 5)
}

/** Why these letters cannot be used, or undefined. `others`: every other project. */
export function keyProblem(key: string, others: readonly { name: string; key: string | null }[]): string | undefined {
    if (key === '') return undefined
    if (key.length < 3) return 'Use 3 to 5 letters.'
    const other = others.find((project) => project.key === key)
    return other ? `${other.name} already uses ${key}.` : undefined
}

/** The letters the server chooses for a name: the initials of three words or more, else the
 *  first three letters, then a fourth if they are taken. */
export function suggestedKey(name: string, taken: ReadonlySet<string>): string {
    const words = name
        .toUpperCase()
        .split(/[^A-Z]+/)
        .filter((word) => word !== '')
    let base =
        words.length >= 3
            ? words
                  .slice(0, 5)
                  .map((word) => word[0])
                  .join('')
            : words.join('').slice(0, 3)
    if (base === '') base = 'PRJ'
    while (base.length < 3) base += 'X'
    if (!taken.has(base)) return base
    const stem = base.slice(0, 3)
    for (const letter of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
        if (!taken.has(stem + letter)) return stem + letter
    }
    return base
}

/** What a refused project call says; `doing` finishes "You don't have permission to …". */
export function projectFailure(error: unknown, doing: string): string {
    if ((error as { code?: unknown } | null)?.code === 'project_key_taken') return KEY_TAKEN
    switch (classify(error)) {
        case 'network':
            return "Can't reach the server. Check your connection and try again."
        case 'unauthorized':
            return "You've been signed out. Sign in from the banner above, then try again."
        case 'validation': {
            const detail = (error as { errors?: { message?: string }[] }).errors?.[0]?.message?.trim().replace(/[.\s]+$/, '')
            return `The server didn't accept that: ${detail || 'check the name and the letters'}.`
        }
        case 'forbidden':
            return `You don't have permission to ${doing}.`
        case 'not_found':
            return 'This project no longer exists.'
        default:
            return 'That did not work. The server had a problem; try again in a moment.'
    }
}
