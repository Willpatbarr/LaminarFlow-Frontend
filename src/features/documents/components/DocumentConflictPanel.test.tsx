import { render, screen, within } from '@solidjs/testing-library'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import type { AspectField } from '@/features/aspects/api'
import type { Doc } from '@/sync'
import { doc } from '@/sync/testing/harness'

import { DocumentConflictPanel } from './DocumentConflictPanel'

// The panel on its own: what "Keep theirs" asks before it sets a version aside (LFW-78).

type Shown = { mine?: Partial<Doc>; theirs?: Partial<Doc>; archived?: boolean; only?: string[]; fields?: AspectField[] }

function show(options: Shown = {}) {
    const onKeepTheirs = vi.fn(async () => {})
    render(() => (
        <DocumentConflictPanel
            conflict={{
                code: 'document_conflict',
                current: doc(options.theirs),
                archived: options.archived ?? false,
                changed_at: new Date().toISOString(),
            }}
            mine={doc(options.mine)}
            only={options.only}
            fields={options.fields}
            onKeepTheirs={onKeepTheirs}
            onUseMine={async () => {}}
            onKeepAsNew={async () => {}}
        />
    ))
    return onKeepTheirs
}

const field = (id: string, label: string) => ({ id, label }) as AspectField

// A document's 409 names nobody, so the panel says so in the ticket panel's words (LFW-77).
describe('who changed the document', () => {
    it.each([
        ['edited', false],
        ['archived', true],
    ])('says someone else %s it', (verb, archived) => {
        show({ mine: { title: 'Mine' }, archived })
        expect(screen.getByRole('region', { name: 'This document needs a decision' })).toHaveTextContent(
            `Someone else ${verb} this document just now.`,
        )
    })
})

describe('"Keep theirs" on a document', () => {
    it('asks first, names what is lost and how to keep it, and Cancel keeps it', async () => {
        const onKeepTheirs = show({ mine: { body: { content: 'Hello MINE' } }, theirs: { body: { content: 'Theirs' } } })
        const user = userEvent.setup()
        const button = screen.getByRole('button', { name: 'Keep theirs' })
        await user.click(button)

        const dialog = screen.getByRole('dialog', { name: 'Set your version aside?' })
        expect(dialog).toHaveTextContent(
            'Your text is not kept. To keep it, choose “Keep mine as a new document” instead.',
        )
        expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus()
        expect(onKeepTheirs).not.toHaveBeenCalled()

        await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
        expect(onKeepTheirs).not.toHaveBeenCalled()

        await user.click(button)
        await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Keep theirs' }))
        expect(onKeepTheirs).toHaveBeenCalledOnce()
    })

    it.each<[string, Shown, string]>([
        [
            // The whole edit is dropped, so a change the panel does not compare is lost too.
            'a change outside the collided fields',
            { mine: { title: 'Mine', body: { content: 'Mine' } }, theirs: { body: { content: 'Theirs' } }, only: ['body.content'] },
            'Your title and text are not kept. To keep them,',
        ],
        [
            "an aspect's fields by their labels",
            { mine: { body: { f1: 'Mine', f2: 'Same' } }, theirs: { body: { f1: 'Theirs', f2: 'Same' } }, fields: [field('f1', 'Motivation'), field('f2', 'Scope')] },
            'Your Motivation is not kept.',
        ],
        [
            "an aspect's text while its type's fields are not known",
            { mine: { body: { f1: 'Mine' } }, theirs: { body: { f1: 'Theirs' } }, fields: [] },
            'Your text is not kept.',
        ],
        [
            'a move the panel does not show',
            { mine: { folder_id: 'f-1' }, theirs: { title: 'Theirs' }, only: ['title'] },
            'Your title and folder are not kept.',
        ],
    ])('names %s', async (_name, options, said) => {
        const onKeepTheirs = show(options)
        await userEvent.setup().click(screen.getByRole('button', { name: 'Keep theirs' }))
        expect(screen.getByRole('dialog')).toHaveTextContent(said)
        expect(onKeepTheirs).not.toHaveBeenCalled()
    })

    it('asks before discarding an edit to an archived document', async () => {
        const onKeepTheirs = show({ mine: { body: { content: 'Mine' } }, archived: true })
        const user = userEvent.setup()
        await user.click(screen.getByRole('button', { name: 'Discard my change' }))
        const dialog = screen.getByRole('dialog')
        expect(dialog).toHaveTextContent('Your text is not kept.')
        await user.click(within(dialog).getByRole('button', { name: 'Discard my change' }))
        expect(onKeepTheirs).toHaveBeenCalledOnce()
    })

    it('keeps theirs at once when nothing would be lost unseen', async () => {
        const onKeepTheirs = show({ mine: { project_id: 'p-2' } })
        await userEvent.setup().click(screen.getByRole('button', { name: 'Keep theirs' }))
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
        expect(onKeepTheirs).toHaveBeenCalledOnce()
    })
})
