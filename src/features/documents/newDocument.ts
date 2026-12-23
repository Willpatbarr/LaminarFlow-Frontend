import { createSignal } from 'solid-js'

import { currentPick } from '@/features/context/pick'
import { ALL_TEAMS } from '@/features/context/rules'
import { createDocument, sync } from '@/sync'

import { CONTENT_KEY } from './content'

/*
┌─ documents ─────────────────────────────────────
│  makeDocument: the one way a new document is made and opened (LAM-97, LAM-115)
├─ out ───────────────────────────────────────────
│      makeDocument(navigate, { aspectTypeId?, projectId?, teamId?, folderId?, focus? })   creates locally, then opens it
│                     (focus 'title': a note, opened with its title ready to type, LFW-2)
│      newDocument(navigate, options)   the same, but asks where first when nothing says (LFW-3)
│      documentAsk, closeDocumentAsk    the question newDocument left open, for the app shell's dialog
│      defaultTeamId()   the team a team-wide document is filed under when none is given
*/
// The team a team-wide document goes under when the caller names none: the picked team,
// else the only team. With All teams picked and several teams there is none: ask.
// A document with a project has no team of its own.
export function defaultTeamId(): string | null {
    const team = currentPick().team
    if (team && team !== ALL_TEAMS) return team
    return sync.teams.length === 1 ? sync.teams[0].id : null
}

type Options = {
    aspectTypeId?: string | null
    projectId?: string | null
    teamId?: string | null
    folderId?: string | null
    /** 'title': New note (LFW-2), which opens with the title focused. */
    focus?: 'title' | null
}

type Navigate = (path: string, options?: { state?: unknown }) => void

// A new document is normal, or an aspect of the type given. An aspect starts
// with every field empty: an absent key is an empty field. The write is local,
// so this works offline.
export async function makeDocument(navigate: Navigate, options: Options = {}) {
    const aspectTypeId = options.aspectTypeId ?? null
    // In a project, or team-wide: under a team, so that "team-wide" is true (LAM-138).
    const projectId = options.projectId ?? null
    const teamId = projectId ? null : (options.teamId ?? defaultTeamId())
    const document = await createDocument({
        title: '',
        type: aspectTypeId ? 'aspect' : 'normal',
        aspect_type_id: aspectTypeId,
        team_id: teamId,
        project_id: projectId,
        // A folder is one of a project's, so only a project's document is filed in one.
        folder_id: projectId ? (options.folderId ?? null) : null,
        body: aspectTypeId ? {} : { [CONTENT_KEY]: '' },
    })
    if (options.focus === 'title') navigate(`/documents/${document.id}`, { state: { focusTitle: true } })
    else navigate(`/documents/${document.id}`)
}

const [asking, setAsking] = createSignal<{ aspectTypeId: string | null; focus: 'title' | null } | null>(null)

/** The "where should it go?" question open now, if any. */
export const documentAsk = asking
export const closeDocumentAsk = () => setAsking(null)

/** Makes the document where the options say, else under the picked team; with nowhere to
 *  file it (All teams, several teams) asks first: the shell's dialog then calls makeDocument. */
export async function newDocument(navigate: Navigate, options: Options = {}) {
    if (options.projectId || options.teamId || defaultTeamId()) return makeDocument(navigate, options)
    setAsking({ aspectTypeId: options.aspectTypeId ?? null, focus: options.focus ?? null })
}
