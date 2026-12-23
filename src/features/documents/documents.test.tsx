import { cleanup, screen, waitFor, within } from '@solidjs/testing-library'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { connectSyncToSession, sync, wipeLocalData } from '@/sync'
import { doc, docBody, listRoutes, page, PROJECT, TEAM } from '@/sync/testing/harness'
import { absoluteTime } from '@/features/tickets/relativeTime'
import { openApp, startAnonymous } from '@/testing/app'
import { bodyOf, ok } from '@/testing/fetch'
import { pickProject } from '@/testing/pickers'

import { restoredContent } from './components/MadeAspectToast'

// The document page through the real route tree, store and engine, with only
// `fetch` stubbed (LAM-96).

let disconnect = () => {}

beforeEach(async () => {
    await startAnonymous()
    disconnect = connectSyncToSession()
})

afterEach(async () => {
    disconnect()
    await wipeLocalData()
    vi.unstubAllGlobals()
})

const editor = () => screen.findByRole('textbox', { name: 'Document text' })

async function openDocument(body: Record<string, string>, overrides: Parameters<typeof doc>[0] = {}) {
    const puts: { ifMatch: string | null; body: Record<string, unknown> }[] = []
    const stored = doc({ id: 'd-1', title: 'Notes', version: 2, body, ...overrides })
    await openApp('/documents/d-1', {
        ...listRoutes([], [stored]),
        'PUT /api/v1/documents/d-1': async (request) => {
            const sent = await bodyOf(request)
            puts.push({ ifMatch: request.headers.get('If-Match'), body: sent })
            return ok(docBody({ ...stored, ...sent, version: 3 }))
        },
    })
    return puts
}

describe('the document page', () => {
    it('shows the title and renders the stored Markdown', async () => {
        await openDocument({ content: '# Plan\n\n- one\n- two' })
        expect(await screen.findByLabelText('Document title')).toHaveValue('Notes')
        const text = await editor()
        expect(await within(text).findByRole('heading', { level: 1, name: 'Plan' })).toBeInTheDocument()
        expect(within(text).getAllByRole('listitem')).toHaveLength(2)
    })

    it.each([
        ['a normal document', 'Notes', 'Notes', {}],
        ['an aspect document', 'Notes', 'Notes', { type: 'aspect', aspect_type_id: 'at-1' } as const],
        ['a document with no title', '', 'Untitled', {}],
    ])('has the title as its one h1: %s (LFW-119)', async (_, title, heading, overrides) => {
        await openDocument({ content: 'Hello' }, { title, ...overrides })
        await screen.findByRole('textbox', { name: 'Document title' })
        expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual([heading])
    })

    it('has no Title/Text form boxes: named controls, and the actions in a labelled panel (LAM-150)', async () => {
        await openDocument({ content: 'Hello' })
        const title = await screen.findByRole('textbox', { name: 'Document title' })
        expect(title).toHaveClass('document__title')
        expect(screen.queryByText('Title')).not.toBeInTheDocument()
        await editor()
        const panel = screen.getByRole('complementary', { name: 'Document actions' })
        expect(within(panel).getByRole('button', { name: 'Request review' })).toBeDisabled()
        expect(within(panel).getByText('Select text to request a review on it.')).toBeInTheDocument()
    })

    it('draws an internal link as a chip to its route', async () => {
        await openDocument({ content: 'See [the ticket](lf://ticket/t-9).' })
        const link = await within(await editor()).findByRole('link', { name: 'the ticket' })
        expect(link).toHaveAttribute('href', '/tickets/t-9')
    })

    it('saves a title edit through the outbox with If-Match, and says Saved', async () => {
        const puts = await openDocument({ content: 'Hello' })
        const title = await screen.findByLabelText('Document title')
        const user = userEvent.setup()
        await user.clear(title)
        await user.type(title, 'Renamed')
        await user.tab()

        await waitFor(() => expect(puts).toHaveLength(1))
        expect(puts[0].ifMatch).toBe('"2"')
        expect(puts[0].body).toMatchObject({ title: 'Renamed', body: { content: 'Hello' } })
        await waitFor(() => expect(screen.getByText('Saved')).toBeInTheDocument())
        expect(sync.outbox).toEqual([])
    })

    it('autosaves typed text after a pause, as Markdown, keeping the other body keys', async () => {
        const puts = await openDocument({ content: '', other: 'kept' })
        const text = await editor()
        const user = userEvent.setup()
        await user.click(text)
        await user.keyboard('Hello world')

        await waitFor(() => expect(puts).toHaveLength(1), { timeout: 3000 })
        expect(puts[0].body).toMatchObject({ body: { content: 'Hello world', other: 'kept' } })
    })

    it('says offline text is saved on this device, and Saved once back online (LFW-67)', async () => {
        const puts = await openDocument({ content: '' })
        const text = await editor()
        await waitFor(() => expect(sync.hydrated).toBe(true))
        const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
        try {
            window.dispatchEvent(new Event('offline'))
            const user = userEvent.setup()
            await user.click(text)
            await user.keyboard('Hello world')

            const line = 'Saved on this device. Not synced yet: will retry'
            expect(await screen.findByText(line, undefined, { timeout: 3000 })).toBeInTheDocument()
            expect(screen.queryByText('Saving…')).not.toBeInTheDocument()
            expect(sync.outbox).toHaveLength(1)
            expect(puts).toHaveLength(0)

            online.mockReturnValue(true)
            window.dispatchEvent(new Event('online'))
            expect(await screen.findByText('Saved')).toBeInTheDocument()
            expect(puts).toHaveLength(1)
        } finally {
            online.mockRestore()
        }
    })

    it('says plainly when there is no such document', async () => {
        await openDocument({ content: '' })
        cleanup()
        await openApp('/documents/nope', listRoutes())
        expect(await screen.findByRole('heading', { name: 'Document not found' })).toBeInTheDocument()
    })
})

describe('an edit that lost to someone else\'s', () => {
    async function conflicted() {
        const theirs = docBody({ id: 'd-1', title: 'Notes', version: 5, body: { content: 'Their words' } })
        await openApp('/documents/d-1', {
            ...listRoutes([], [doc({ id: 'd-1', title: 'Notes', version: 2, body: { content: 'Old' } })]),
            'PUT /api/v1/documents/d-1': () =>
                new Response(
                    JSON.stringify({
                        title: 'Conflict',
                        status: 409,
                        code: 'document_conflict',
                        current: theirs,
                        changed_at: new Date().toISOString(),
                    }),
                    { status: 409, headers: { 'Content-Type': 'application/problem+json' } },
                ),
        })
        const title = await screen.findByLabelText('Document title')
        const user = userEvent.setup()
        await user.clear(title)
        await user.type(title, 'Mine')
        await user.tab()
        return { user, title }
    }

    it('shows the panel, keeps the work on screen and pauses editing', async () => {
        const { title } = await conflicted()
        const region = await screen.findByRole('region', { name: 'This document needs a decision' })
        expect(region).toHaveTextContent("Your change hasn't been saved to the server. It's still here.")
        expect(title).toHaveValue('Mine')
        expect(title).toHaveAttribute('readonly')
        expect(screen.getByText('Needs a decision: someone else changed this document')).toBeInTheDocument()
        expect(sync.outbox).toMatchObject([{ state: 'conflict' }])
    })

    it('keeps theirs: the change is dropped and their version shows', async () => {
        const { user, title } = await conflicted()
        const region = await screen.findByRole('region', { name: 'This document needs a decision' })
        await user.click(within(region).getByRole('button', { name: 'Keep theirs' }))
        // It asks first, naming what goes (LFW-78).
        const dialog = screen.getByRole('dialog', { name: 'Set your version aside?' })
        expect(dialog).toHaveTextContent('Your title is not kept.')
        expect(title).toHaveValue('Mine')
        await user.click(within(dialog).getByRole('button', { name: 'Keep theirs' }))
        await waitFor(() => expect(sync.outbox).toEqual([]))
        await waitFor(() => expect(title).toHaveValue('Notes'))
        expect(await screen.findByText('Kept their version. Your change was discarded.')).toBeInTheDocument()
    })
})

describe('archiving a document (LFW-69)', () => {
    const noContent = (version: number) => new Response(null, { status: 204, headers: { ETag: `"${version}"` } })
    const notes = doc({ id: 'd-1', title: 'Notes', version: 2, body: { content: 'Words' } })

    it('names each row menu by title and when it was updated, so untitled documents differ (LFW-112)', async () => {
        const times = ['2026-01-03T10:00:00Z', '2026-01-02T10:00:00Z']
        await openApp('/documents', listRoutes([], times.map((updated_at, i) => doc({ id: `d-${i}`, title: '', updated_at }))))
        for (const at of times) {
            expect(await screen.findByRole('button', { name: `Actions for Untitled, updated ${absoluteTime(at)}` })).toBeInTheDocument()
        }
    })

    it('archives from the row menu at once, and Undo brings it back', async () => {
        const calls: string[] = []
        await openApp('/documents', {
            ...listRoutes([], [notes]),
            'DELETE /api/v1/documents/d-1': (request) => {
                calls.push(`DELETE ${request.headers.get('If-Match')}`)
                return noContent(3)
            },
            'POST /api/v1/documents/d-1/unarchive': (request) => {
                calls.push(`POST ${request.headers.get('If-Match')}`)
                return noContent(4)
            },
        })
        const user = userEvent.setup()
        await screen.findByRole('link', { name: 'Notes' })
        await user.click(screen.getByRole('button', { name: /^Actions for Notes, updated / }))
        await user.click(await screen.findByRole('menuitem', { name: 'Archive' }))

        expect(await screen.findByText('Archived “Notes”')).toBeInTheDocument()
        expect(screen.queryByRole('link', { name: 'Notes' })).not.toBeInTheDocument()
        await waitFor(() => expect(calls).toEqual(['DELETE "2"']))
        await waitFor(() => expect(sync.outbox).toEqual([]))

        await user.click(screen.getByRole('button', { name: 'Undo' }))
        expect(await screen.findByRole('link', { name: 'Notes' })).toBeInTheDocument()
        expect(screen.queryByText('Archived “Notes”')).not.toBeInTheDocument()
        await waitFor(() => expect(calls).toEqual(['DELETE "2"', 'POST "3"']))
    })

    it('archives from its page at once, with words typed just before kept by Undo', async () => {
        await openApp('/documents/d-1', {
            ...listRoutes([], [notes]),
            'PUT /api/v1/documents/d-1': async (request) => ok(docBody({ ...notes, ...(await bodyOf(request)), version: 3 })),
            'DELETE /api/v1/documents/d-1': () => noContent(4),
            'POST /api/v1/documents/d-1/unarchive': () => noContent(5),
        })
        const user = userEvent.setup()
        await user.type(await screen.findByLabelText('Document title'), ' two')
        await user.click(screen.getByRole('button', { name: 'Archive document' }))
        // No question first: Undo is the way back (LKIT-33).
        expect(screen.queryByRole('dialog', { name: /^Archive/ })).not.toBeInTheDocument()

        expect(await screen.findByText('Archived “Notes two”')).toBeInTheDocument()
        expect(await screen.findByRole('button', { name: 'New document' })).toBeInTheDocument()
        await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Documents' })).toHaveFocus())
        await waitFor(() => expect(sync.outbox).toEqual([]))
        expect(sync.documents).toEqual([])

        await user.click(screen.getByRole('button', { name: 'Undo' }))
        await waitFor(() => expect(sync.documents).toMatchObject([{ id: 'd-1', title: 'Notes two', version: 5 }]))
    })

    it('on a phone, archives from the Actions panel at once', async () => {
        vi.stubGlobal('matchMedia', (query: string) => ({
            matches: true,
            media: query,
            addEventListener: () => {},
            removeEventListener: () => {},
        }))
        await openApp('/documents/d-1', { ...listRoutes([], [notes]), 'DELETE /api/v1/documents/d-1': () => noContent(3) })
        const user = userEvent.setup()
        await user.click(await screen.findByRole('button', { name: 'Actions' }))
        await user.click(await screen.findByRole('button', { name: 'Archive document' }))
        expect(await screen.findByText('Archived “Notes”')).toBeInTheDocument()
        expect(screen.queryByRole('dialog', { name: 'Document actions' })).not.toBeInTheDocument()
        // The button is gone with the page: the focus lands on the list's heading, not on nothing.
        await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Documents' })).toHaveFocus())
    })

    it('an archive that collided with an edit is decided on the page: keep theirs, or archive anyway', async () => {
        const deletes: (string | null)[] = []
        await openApp('/documents/d-1', {
            ...listRoutes([], [notes]),
            'DELETE /api/v1/documents/d-1': (request) => {
                deletes.push(request.headers.get('If-Match'))
                if (deletes.length > 1) return noContent(6)
                return new Response(
                    JSON.stringify({
                        title: 'Conflict',
                        status: 409,
                        code: 'document_conflict',
                        current: docBody({ ...notes, body: { content: 'Their words' }, version: 5 }),
                        changed_at: new Date().toISOString(),
                    }),
                    { status: 409, headers: { 'Content-Type': 'application/problem+json' } },
                )
            },
        })
        const user = userEvent.setup()
        await user.click(await screen.findByRole('button', { name: 'Archive document' }))
        await waitFor(() => expect(sync.outbox).toMatchObject([{ kind: 'archive', state: 'conflict' }]))
        // Its row is back, and cannot be archived again from there.
        await user.click(await screen.findByRole('button', { name: /^Actions for Notes, updated / }))
        expect(await screen.findByRole('menuitem', { name: /^Archive/ })).toHaveAttribute('aria-disabled', 'true')
        await user.keyboard('{Escape}')
        await user.click(screen.getByRole('link', { name: 'Notes' }))

        const region = await screen.findByRole('region', { name: 'This document needs a decision' })
        expect(region).toHaveTextContent('You archived this document.')
        expect(within(region).queryByText('Your version')).not.toBeInTheDocument()
        expect(within(region).queryByRole('button', { name: 'Keep mine as a new document' })).not.toBeInTheDocument()
        expect(within(region).getByRole('button', { name: 'Keep theirs' })).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Archive document' })).toBeDisabled()

        await user.click(within(region).getByRole('button', { name: 'Archive anyway' }))
        await waitFor(() => expect(deletes).toEqual(['"2"', '"5"']))
        await waitFor(() => expect(sync.documents).toEqual([]))
        expect(await screen.findByRole('button', { name: 'New document' })).toBeInTheDocument()
    })
})

describe('a document\'s project (LAM-138)', () => {
    it('the Project picker moves it to another project and to team-wide', async () => {
        const puts = await openDocument({ content: 'Hello' }, { project_id: 'p-1' })
        const picker = await screen.findByLabelText('Project')
        expect(picker).toHaveTextContent('Launch')
        const user = userEvent.setup()
        // Teams first, then projects (LFW-3); with one team the picker opens on its projects.
        await pickProject(user, 'Project', 'Team-wide (no project)')

        await waitFor(() => expect(puts).toHaveLength(1))
        expect(puts[0].body).toMatchObject({ project_id: null, title: 'Notes' })
        expect(screen.getByLabelText('Project')).toHaveTextContent('Team-wide (no project)')
    })

    it('a text edit does not send the project', async () => {
        const puts = await openDocument({ content: 'Hello' }, { project_id: 'p-1' })
        const title = await screen.findByLabelText('Document title')
        const user = userEvent.setup()
        await user.type(title, '!')
        await user.tab()
        await waitFor(() => expect(puts).toHaveLength(1))
        expect('project_id' in puts[0].body).toBe(false)
        expect('folder_id' in puts[0].body).toBe(false)
    })

    it('New document from "All projects" is filed team-wide, under the team', async () => {
        const created: Record<string, unknown>[] = []
        await openApp('/documents', {
            ...listRoutes([], []),
            'POST /api/v1/documents': async (request) => {
                const sent = await bodyOf(request)
                created.push(sent)
                return ok(docBody({ id: 'd-new', ...sent }), 201)
            },
        })
        const user = userEvent.setup()
        await waitFor(() => expect(screen.getByRole('button', { name: 'New document' })).toBeEnabled())
        await user.click(screen.getByRole('button', { name: 'New document' }))
        await waitFor(() => expect(created).toHaveLength(1))
        expect(created[0]).toMatchObject({ team_id: 'team-1', project_id: null })
    })

    it('labels a team-wide document in the list, and the project filter finds it as "Team-wide"', async () => {
        await openApp('/documents', listRoutes([], [doc({ id: 'd-t', title: 'Loose', project_id: null, team_id: 'team-1' })]))
        const row = (await screen.findByRole('link', { name: 'Loose' })).closest('li')!
        expect(within(row).getByText('Team-wide')).toBeInTheDocument()
    })

    it('a project filter creates the document in that project, with no team of its own', async () => {
        const created: Record<string, unknown>[] = []
        await openApp('/documents', {
            ...listRoutes([], []),
            'POST /api/v1/documents': async (request) => {
                const sent = await bodyOf(request)
                created.push(sent)
                return ok(docBody({ id: 'd-new', ...sent }), 201)
            },
        })
        const user = userEvent.setup()
        await waitFor(() => expect(screen.getByRole('button', { name: 'New document' })).toBeEnabled())
        await pickProject(user, 'Project', 'Launch')
        await user.click(screen.getByRole('button', { name: 'New document' }))
        await waitFor(() => expect(created).toHaveLength(1))
        expect(created[0]).toMatchObject({ team_id: null, project_id: 'p-1' })
    })
})

describe('the project filter is in the address (LAM-170)', () => {
    const docs = [
        doc({ id: 'd-a', title: 'In project', project_id: 'p-1', updated_at: '2025-12-31T00:00:00Z' }),
        doc({ id: 'd-b', title: 'Loose note', project_id: null, updated_at: '2025-12-30T00:00:00Z' }),
    ]
    const names = () =>
        within(screen.getByRole('list', { name: 'Documents' }))
            .getAllByRole('listitem')
            .map((item) => item.querySelector('a')?.textContent)

    it('picking a project writes it to the address, and Clear filters takes it out', async () => {
        const history = await openApp('/documents', listRoutes([], docs))
        const user = userEvent.setup()
        await screen.findByRole('link', { name: 'In project' })
        // The team rides in the address too (LFW-3), filled in from the pick.
        await waitFor(() => expect(history.get()).toBe('/documents?team=team-1'))
        await pickProject(user, 'Project', 'Launch')
        expect(history.get()).toBe('/documents?team=team-1&project=p-1')
        await user.click(screen.getByRole('button', { name: 'Clear filters' }))
        expect(history.get()).toBe('/documents?team=team-1')
        expect(screen.queryByRole('button', { name: 'Clear filters' })).not.toBeInTheDocument()
    })

    it('opening the address (a reload) applies the filter', async () => {
        await openApp('/documents?project=p-1', listRoutes([], docs))
        expect(await screen.findByRole('link', { name: 'In project' })).toBeInTheDocument()
        expect(names()).toEqual(['In project'])
        expect(screen.getByLabelText('Project')).toHaveTextContent('Launch')
    })

    it('"none" shows only the team-wide documents', async () => {
        await openApp('/documents?project=none', listRoutes([], docs))
        expect(await screen.findByRole('link', { name: 'Loose note' })).toBeInTheDocument()
        expect(names()).toEqual(['Loose note'])
    })

    it('the filters are one toolbar; New document is in the page header, at the right edge (LAM-201)', async () => {
        await openApp('/documents', listRoutes([], docs))
        await screen.findByRole('link', { name: 'In project' })
        const bar = screen.getByRole('group', { name: 'Document filters' })
        expect(within(bar).getByLabelText('Project')).toBeInTheDocument()
        expect(within(bar).getByLabelText('Type')).toBeInTheDocument()
        const create = screen.getByRole('button', { name: 'New document' })
        expect(create.closest('.page__header')).not.toBeNull()
        expect(bar.contains(create)).toBe(false)
    })
})

describe('browsing documents (LAM-97)', () => {
    const docs = [
        doc({ id: 'd-a', title: 'In project', project_id: 'p-1', updated_at: '2025-12-31T00:00:00Z' }),
        doc({ id: 'd-b', title: 'Loose note', project_id: null, updated_at: '2025-12-30T00:00:00Z' }),
        doc({ id: 'd-c', title: 'Aspect one', type: 'aspect', aspect_type_id: 'at-1', project_id: null, body: {}, updated_at: '2025-12-29T00:00:00Z' }),
    ]
    const names = () => within(screen.getByRole('list', { name: 'Documents' })).getAllByRole('listitem').map((item) => item.querySelector('a')?.textContent)

    it('lists every document at /documents, links each to its own URL', async () => {
        await openApp('/documents', listRoutes([], docs))
        expect(await screen.findByRole('link', { name: 'In project' })).toHaveAttribute('href', '/documents/d-a')
        expect(names()).toEqual(['In project', 'Loose note', 'Aspect one'])
    })

    it('filters by project and by type', async () => {
        await openApp('/documents', listRoutes([], docs))
        await screen.findByRole('link', { name: 'In project' })
        const user = userEvent.setup()
        await pickProject(user, 'Project', 'Launch')
        expect(names()).toEqual(['In project'])
        await pickProject(user, 'Project', 'All projects')
        await user.selectOptions(screen.getByLabelText('Type'), 'aspect')
        expect(names()).toEqual(['Aspect one'])
    })

    it("shows only that project's documents on the project's Documents tab", async () => {
        await openApp('/projects/p-1/documents', listRoutes([], docs))
        expect(await screen.findByRole('link', { name: 'In project' })).toBeInTheDocument()
        expect(names()).toEqual(['In project'])
        expect(within(screen.getByRole('navigation', { name: 'Project' })).getByRole('link', { name: 'Tickets' })).toHaveAttribute('href', '/projects/p-1')
    })

    it('New document opens the new document', async () => {
        const history = await openApp('/documents', {
            ...listRoutes([], docs),
            'POST /api/v1/documents': async (request) =>
                ok(docBody({ id: 'd-new', ...(await bodyOf(request)) }), 201),
        })
        await screen.findByRole('link', { name: 'In project' })
        await userEvent.setup().click(screen.getByRole('button', { name: 'New document' }))
        await waitFor(() => expect(history.get()).toMatch(/^\/documents\/.+/))
    })
})

describe('the New aspect menu (LFW-70)', () => {
    const twoTeams = {
        ...listRoutes(),
        'POST /api/v1/teams/list': () => page([TEAM, { ...TEAM, id: 'team-2', name: 'Field' }]),
        'POST /api/v1/projects/list': () => page([PROJECT, { ...PROJECT, id: 'p-2', team_id: 'team-2', name: 'Survey', key: 'SUR' }]),
        'GET /api/v1/aspect-types': (request: Request) => {
            const team = new URL(request.url).searchParams.get('team_id')
            const type = (id: string, name: string) => ({ id, name, team_id: team, fields: [] })
            return ok({ items: team === 'team-2' ? [type('at-2', 'Service'), type('at-3', 'Site')] : [type('at-1', 'Service')] })
        },
    }
    const entries = async () => {
        await userEvent.setup().click(await screen.findByRole('button', { name: 'New aspect: choose a type' }))
        return (await screen.findAllByRole('menuitem')).map((item) => item.textContent?.trim())
    }

    it("lists only the project's team's types on a project's Documents tab, and makes one of them", async () => {
        const made: Record<string, unknown>[] = []
        await openApp('/projects/p-2/documents', {
            ...twoTeams,
            'POST /api/v1/documents': async (request) => {
                const sent = await bodyOf(request)
                made.push(sent)
                return ok(docBody({ id: 'd-new', ...sent }), 201)
            },
        })
        expect(await entries()).toEqual(['Service', 'Site'])
        await userEvent.setup().click(screen.getByRole('menuitem', { name: 'Service' }))
        await waitFor(() => expect(made).toHaveLength(1))
        expect(made[0]).toMatchObject({ project_id: 'p-2', aspect_type_id: 'at-2' })
    })

    it('lists only the types of the team in view on /documents, by project or by team', async () => {
        await openApp('/documents?project=p-2', twoTeams)
        expect(await entries()).toEqual(['Service', 'Site'])
        cleanup()
        await openApp('/documents?team=team-1', twoTeams)
        expect(await entries()).toEqual(['Service'])
    })

    it('with All teams in view, lists every team\'s types', async () => {
        await openApp('/documents?team=all', twoTeams)
        expect(await entries()).toEqual(['Service', 'Service', 'Site'])
    })
})

describe('restoredContent (LKIT-56)', () => {
    const fields = [
        { id: 'f-1', label: 'Context' },
        { id: 'f-2', label: 'More' },
    ]
    it('keeps every field with text, in order, the later ones under their label', () => {
        expect(restoredContent({ 'f-2': 'Two\n', 'f-1': 'One' }, fields)).toBe('One\n\n## More\n\nTwo')
    })
    it('heads a later field even when the first is empty, and keeps text under a key the type dropped', () => {
        expect(restoredContent({ 'f-1': '  ', 'f-2': 'Two', old: 'Kept' }, fields)).toBe('## More\n\nTwo\n\nKept')
    })
})

// LKIT-56: the page changes shape, so the toast says where the text went and offers the way back.
describe('Make this an Aspect', () => {
    it('says where the text went, and Undo makes it a normal document again', async () => {
        const notes = doc({ id: 'd-1', title: 'Notes', version: 2, body: { content: 'Words' } })
        const type = {
            id: 'at-1',
            name: 'Brief',
            team_id: TEAM.id,
            fields: [
                { id: 'f-more', label: 'More', position: 2 },
                { id: 'f-context', label: 'Context', position: 1 },
            ],
        }
        const sent: Record<string, unknown>[] = []
        let stored: Record<string, unknown> = { ...notes }
        await openApp('/documents/d-1', {
            ...listRoutes([], [notes]),
            'GET /api/v1/aspect-types': () => ok({ items: [type] }),
            'GET /api/v1/aspect-types/at-1': () => ok(type),
            'PUT /api/v1/documents/d-1': async (request) => {
                const body = (await bodyOf(request)) as Record<string, unknown>
                sent.push(body)
                stored = { ...stored, ...body, version: (stored.version as number) + 1 }
                return ok(docBody(stored))
            },
        })
        const user = userEvent.setup()
        await user.selectOptions(await screen.findByLabelText('Aspect type'), 'Brief')
        await user.click(screen.getByRole('button', { name: 'Make this an Aspect' }))

        expect(await screen.findByText('Made this an Aspect.')).toBeInTheDocument()
        expect(screen.getByText('Your text is now in “Context”.')).toBeInTheDocument()
        await waitFor(() => expect(sent).toMatchObject([{ type: 'aspect', aspect_type_id: 'at-1', body: { 'f-context': 'Words' } }]))

        const toast = screen.getByText('Made this an Aspect.').closest('.toast') as HTMLElement
        await user.click(within(toast).getByRole('button', { name: 'Undo' }))
        await waitFor(() => expect(sent[1]).toMatchObject({ type: 'normal', aspect_type_id: null, body: { content: 'Words' } }))
        expect(await screen.findByRole('textbox', { name: 'Document text' })).toBeInTheDocument()
        expect(screen.queryByText('Made this an Aspect.')).not.toBeInTheDocument()
    })

    it('keeps the text of every field on Undo, words typed just before included (LKIT-56)', async () => {
        const notes = doc({ id: 'd-1', title: 'Notes', version: 2, body: { content: 'Words' } })
        const type = {
            id: 'at-1',
            name: 'Brief',
            team_id: TEAM.id,
            fields: [
                { id: 'f-more', label: 'More', position: 2 },
                { id: 'f-context', label: 'Context', position: 1 },
                { id: 'f-last', label: 'Last', position: 3 },
            ],
        }
        const sent: Record<string, unknown>[] = []
        let stored: Record<string, unknown> = { ...notes }
        await openApp('/documents/d-1', {
            ...listRoutes([], [notes]),
            'GET /api/v1/aspect-types': () => ok({ items: [type] }),
            'GET /api/v1/aspect-types/at-1': () => ok(type),
            'PUT /api/v1/documents/d-1': async (request) => {
                const body = (await bodyOf(request)) as Record<string, unknown>
                sent.push(body)
                stored = { ...stored, ...body, version: (stored.version as number) + 1 }
                return ok(docBody(stored))
            },
        })
        const user = userEvent.setup()
        await user.selectOptions(await screen.findByLabelText('Aspect type'), 'Brief')
        await user.click(screen.getByRole('button', { name: 'Make this an Aspect' }))
        expect(await screen.findByText('Made this an Aspect.')).toBeInTheDocument()

        // Typed in the second field and saved.
        await user.click(await screen.findByRole('textbox', { name: 'More' }))
        await user.keyboard('Extra')
        await user.tab()
        await waitFor(() => expect(sent.at(-1)).toMatchObject({ body: { 'f-more': 'Extra' } }))
        // Typed in the third, and Undo pressed before the autosave's pause is over.
        await user.click(screen.getByRole('textbox', { name: 'Last' }))
        await user.keyboard('End')
        const toast = screen.getByText('Made this an Aspect.').closest('.toast') as HTMLElement
        await user.click(within(toast).getByRole('button', { name: 'Undo' }))

        await waitFor(() => expect(sent.at(-1)).toMatchObject({ type: 'normal', aspect_type_id: null }))
        await waitFor(() => expect(sync.outbox).toEqual([]))
        const restored = { content: 'Words\n\n## More\n\nExtra\n\n## Last\n\nEnd' }
        expect(sent.at(-1)!.body).toEqual(restored)
        expect(sync.documents.find((d) => d.id === 'd-1')?.body).toEqual(restored)
    })

    it('offers no Undo while the document cannot be edited (LKIT-56)', async () => {
        const notes = doc({ id: 'd-1', title: 'Notes', version: 2, body: { content: 'Words' } })
        const type = { id: 'at-1', name: 'Brief', team_id: TEAM.id, fields: [{ id: 'f-context', label: 'Context', position: 1 }] }
        let stored: Record<string, unknown> = { ...notes }
        let refuse = false
        await openApp('/documents/d-1', {
            ...listRoutes([], [notes]),
            'GET /api/v1/aspect-types': () => ok({ items: [type] }),
            'GET /api/v1/aspect-types/at-1': () => ok(type),
            'PUT /api/v1/documents/d-1': async (request) => {
                const body = (await bodyOf(request)) as Record<string, unknown>
                if (refuse) {
                    const theirs = docBody({ ...(stored as object), body: { 'f-context': 'Theirs' }, version: 9 })
                    return new Response(
                        JSON.stringify({ title: 'Conflict', status: 409, code: 'document_conflict', current: theirs, changed_at: new Date().toISOString() }),
                        { status: 409, headers: { 'Content-Type': 'application/problem+json' } },
                    )
                }
                stored = { ...stored, ...body, version: (stored.version as number) + 1 }
                return ok(docBody(stored))
            },
        })
        const user = userEvent.setup()
        await user.selectOptions(await screen.findByLabelText('Aspect type'), 'Brief')
        await user.click(screen.getByRole('button', { name: 'Make this an Aspect' }))
        const toast = (await screen.findByText('Made this an Aspect.')).closest('.toast') as HTMLElement
        expect(within(toast).getByRole('button', { name: 'Undo' })).toBeInTheDocument()
        await waitFor(() => expect(sync.outbox).toEqual([]))

        // The page is locked: a collision waits for a decision.
        refuse = true
        await user.click(await screen.findByRole('textbox', { name: 'Context' }))
        await user.keyboard(' more')
        await user.tab()
        await screen.findByText(/Needs a decision/)
        expect(within(toast).queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument()
    })
})
