import { screen, waitFor, within } from '@solidjs/testing-library'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { connectSyncToSession, wipeLocalData } from '@/sync'
import { listRoutes, page, PROJECT, TEAM } from '@/sync/testing/harness'
import { openApp } from '@/testing/app'
import { bodyOf, ok, problem } from '@/testing/fetch'

import { keyLetters, keyProblem, suggestedKey } from './projectKey'

// LFW-2: a project's ticket id letters, chosen when it is made and changed later, as the
// Swift app's project sheets do. Against the real store and engine with only fetch stubbed.

describe('the rules', () => {
    it('keeps capitals only, five at most', () => {
        expect(keyLetters('ab-c1 def')).toBe('ABCDE')
        expect(keyLetters('é')).toBe('')
    })

    it('suggests what the server would choose', () => {
        expect(suggestedKey('Mobile app', new Set())).toBe('MOB')
        expect(suggestedKey('My mobile app', new Set())).toBe('MMA')
        expect(suggestedKey('My mobile app', new Set(['MMA']))).toBe('MMAA')
        expect(suggestedKey('42', new Set())).toBe('PRJ')
        expect(suggestedKey('Q', new Set())).toBe('QXX')
    })

    it('says why letters cannot be used', () => {
        expect(keyProblem('', [])).toBeUndefined()
        expect(keyProblem('AB', [])).toBe('Use 3 to 5 letters.')
        expect(keyProblem('LAU', [{ name: 'Launch', key: 'LAU' }])).toBe('Launch already uses LAU.')
        expect(keyProblem('LCH', [{ name: 'Launch', key: 'LAU' }])).toBeUndefined()
    })
})

let disconnect: () => void
beforeEach(() => {
    disconnect = connectSyncToSession()
})
afterEach(async () => {
    disconnect()
    await wipeLocalData()
    vi.unstubAllGlobals()
})

describe('making a project', () => {
    it('shows the letters the server would choose, and sends typed ones', async () => {
        const user = userEvent.setup()
        let sent: Record<string, unknown> | undefined
        await openApp('/', {
            ...listRoutes(),
            'POST /api/v1/projects': async (request) => {
                sent = await bodyOf(request)
                return ok({ ...PROJECT, id: 'p-2', name: 'My mobile app', key: 'MOB' })
            },
        })
        await user.click(await screen.findByRole('button', { name: 'New project in Core' }))
        const dialog = await screen.findByRole('dialog', { name: 'New project in Core' })
        await user.type(within(dialog).getByLabelText(/^Name/), 'My mobile app')
        const letters = within(dialog).getByLabelText('Ticket ID letters')
        expect(letters).toHaveAttribute('placeholder', 'MMA')
        expect(within(dialog).getByText(/Leave them empty and the server picks, usually the ones shown\./)).toBeInTheDocument()

        await user.type(letters, 'la')
        expect(letters).toHaveValue('LA')
        expect(within(dialog).getByText('Use 3 to 5 letters.')).toBeInTheDocument()
        expect(within(dialog).getByRole('button', { name: 'Create project' })).toBeDisabled()
        await user.type(letters, 'u')
        expect(within(dialog).getByText('Launch already uses LAU.')).toBeInTheDocument()
        await user.clear(letters)
        await user.type(letters, 'mob')
        await user.click(within(dialog).getByRole('button', { name: 'Create project' }))

        await waitFor(() => expect(sent).toEqual({ team_id: 'team-1', name: 'My mobile app', key: 'MOB', bare: false }))
    })

    it('leaves the letters to the server when none are typed', async () => {
        const user = userEvent.setup()
        let sent: Record<string, unknown> | undefined
        await openApp('/', {
            ...listRoutes(),
            'POST /api/v1/projects': async (request) => {
                sent = await bodyOf(request)
                return ok({ ...PROJECT, id: 'p-2', name: 'Runtime', key: 'RUN' })
            },
        })
        await user.click(await screen.findByRole('button', { name: 'New project in Core' }))
        const dialog = await screen.findByRole('dialog', { name: 'New project in Core' })
        await user.type(within(dialog).getByLabelText(/^Name/), 'Runtime{Enter}')
        await waitFor(() => expect(sent).toBeDefined())
        expect(sent).not.toHaveProperty('key')
    })

    it('says so when another project already has the letters, and keeps the dialog open', async () => {
        const user = userEvent.setup()
        await openApp('/', { ...listRoutes(), 'POST /api/v1/projects': () => problem(409, 'project_key_taken') })
        await user.click(await screen.findByRole('button', { name: 'New project in Core' }))
        const dialog = await screen.findByRole('dialog', { name: 'New project in Core' })
        await user.type(within(dialog).getByLabelText(/^Name/), 'Runtime')
        await user.type(within(dialog).getByLabelText('Ticket ID letters'), 'RUN{Enter}')
        expect(
            await within(dialog).findByText('Another project in this workspace already uses those letters. Choose different ones.'),
        ).toBeInTheDocument()
        expect(screen.getByRole('dialog', { name: 'New project in Core' })).toBeInTheDocument()
    })
})

const SETTINGS = `/teams/${TEAM.id}/settings`

describe("changing a project's letters", () => {
    it("lists the team's projects with their letters, and Edit changes them", async () => {
        const user = userEvent.setup()
        let sent: unknown
        await openApp(SETTINGS, {
            ...listRoutes(),
            [`PUT /api/v1/projects/${PROJECT.id}`]: async (request) => {
                sent = await bodyOf(request)
                return ok({ ...PROJECT, key: 'LCH' })
            },
        })
        const section = await screen.findByRole('region', { name: 'Projects' })
        expect(within(section).getByText('Launch')).toBeInTheDocument()
        expect(within(section).getByText('LAU')).toBeInTheDocument()
        expect(within(section).getByText("The letters are what each project's tickets start with, like MMA in MMA-12.")).toBeInTheDocument()

        await user.click(within(section).getByRole('button', { name: 'Edit Launch' }))
        const dialog = await screen.findByRole('dialog', { name: 'Edit project' })
        const letters = within(dialog).getByLabelText('Ticket ID letters')
        expect(letters).toHaveValue('LAU')
        expect(within(dialog).getByText(/Changing them renames this project's tickets; the numbers stay/)).toBeInTheDocument()
        expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled()
        await user.clear(letters)
        await user.type(letters, 'lch')
        await user.click(within(dialog).getByRole('button', { name: 'Save' }))

        await waitFor(() => expect(sent).toEqual({ name: 'Launch', key: 'LCH' }))
        await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit project' })).toBeNull())
        expect(await within(section).findByText('LCH')).toBeInTheDocument()
    })

    it('sends a new name without the letters when only the name changed', async () => {
        const user = userEvent.setup()
        let sent: unknown
        await openApp(SETTINGS, {
            ...listRoutes(),
            [`PUT /api/v1/projects/${PROJECT.id}`]: async (request) => {
                sent = await bodyOf(request)
                return ok({ ...PROJECT, name: 'Liftoff' })
            },
        })
        const section = await screen.findByRole('region', { name: 'Projects' })
        await user.click(within(section).getByRole('button', { name: 'Edit Launch' }))
        const dialog = await screen.findByRole('dialog', { name: 'Edit project' })
        const name = within(dialog).getByLabelText(/^Name/)
        await user.clear(name)
        await user.type(name, 'Liftoff{Enter}')
        await waitFor(() => expect(sent).toEqual({ name: 'Liftoff' }))
    })

    it('keeps the dialog open and says why when the server refuses the letters', async () => {
        const user = userEvent.setup()
        await openApp(SETTINGS, {
            ...listRoutes(),
            'POST /api/v1/projects/list': () => page([PROJECT]),
            [`PUT /api/v1/projects/${PROJECT.id}`]: () => problem(409, 'project_key_taken'),
        })
        const section = await screen.findByRole('region', { name: 'Projects' })
        await user.click(within(section).getByRole('button', { name: 'Edit Launch' }))
        const dialog = await screen.findByRole('dialog', { name: 'Edit project' })
        const letters = within(dialog).getByLabelText('Ticket ID letters')
        await user.clear(letters)
        await user.type(letters, 'TAKEN{Enter}')
        expect(
            await within(dialog).findByText('Another project in this workspace already uses those letters. Choose different ones.'),
        ).toBeInTheDocument()
        expect(within(section).getByText('LAU')).toBeInTheDocument()
    })
})
