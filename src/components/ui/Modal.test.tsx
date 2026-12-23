import { render, screen, waitFor, within } from '@solidjs/testing-library'
import userEvent from '@testing-library/user-event'
import { createSignal, Show } from 'solid-js'
import { describe, expect, it, vi } from 'vitest'

import { Input } from './Input'
import { Modal } from './Modal'

// The way a screen uses it: a button opens it, and it is mounted while open.
function Harness(props: { onConfirm?: () => void; withField?: boolean; confirmDisabled?: boolean }) {
    const [open, setOpen] = createSignal(false)
    const [text, setText] = createSignal('')
    return (
        <>
            <button type="button" onClick={() => setOpen(true)}>
                Open
            </button>
            <Show when={open()}>
                <Modal
                    title="Delete status?"
                    consequence="2 tickets move to To Do."
                    confirm="Delete"
                    destructive
                    confirmDisabled={props.confirmDisabled}
                    onConfirm={() => {
                        props.onConfirm?.()
                        setOpen(false)
                    }}
                    onCancel={() => setOpen(false)}
                >
                    <Show when={props.withField}>
                        <Input label="Name" value={text()} onInput={setText} />
                    </Show>
                </Modal>
            </Show>
        </>
    )
}

describe('Modal', () => {
    it('is a labelled, described modal dialog', async () => {
        render(() => <Harness />)
        await userEvent.click(screen.getByRole('button', { name: 'Open' }))

        const dialog = screen.getByRole('dialog', { name: 'Delete status?' })
        expect(dialog).toHaveAttribute('aria-modal', 'true')
        expect(dialog).toHaveAccessibleDescription('2 tickets move to To Do.')
    })

    it('starts on Cancel, so Enter on a just-opened destructive dialog is not the destructive act', async () => {
        const onConfirm = vi.fn()
        render(() => <Harness onConfirm={onConfirm} />)
        const user = userEvent.setup()
        await user.click(screen.getByRole('button', { name: 'Open' }))

        expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus()
        await user.keyboard('{Enter}')

        expect(onConfirm).not.toHaveBeenCalled()
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })

    it('starts in the field when it has one, and Enter there confirms', async () => {
        const onConfirm = vi.fn()
        render(() => <Harness onConfirm={onConfirm} withField />)
        const user = userEvent.setup()
        await user.click(screen.getByRole('button', { name: 'Open' }))

        expect(screen.getByLabelText('Name')).toHaveFocus()
        await user.keyboard('abc{Enter}')

        expect(onConfirm).toHaveBeenCalledTimes(1)
    })

    it('keeps Tab inside the dialog, in both directions', async () => {
        render(() => <Harness />)
        const user = userEvent.setup()
        await user.click(screen.getByRole('button', { name: 'Open' }))
        const cancel = screen.getByRole('button', { name: 'Cancel' })
        const confirm = screen.getByRole('button', { name: 'Delete' })

        await user.tab()
        expect(confirm).toHaveFocus()
        await user.tab()
        expect(cancel).toHaveFocus()
        await user.tab({ shift: true })
        expect(confirm).toHaveFocus()
    })

    it('closes on Escape and gives focus back to what opened it', async () => {
        render(() => <Harness />)
        const user = userEvent.setup()
        const opener = screen.getByRole('button', { name: 'Open' })
        await user.click(opener)

        await user.keyboard('{Escape}')

        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
        expect(opener).toHaveFocus()
    })

    it('closes on a click on the backdrop, not on a click inside', async () => {
        render(() => <Harness />)
        const user = userEvent.setup()
        await user.click(screen.getByRole('button', { name: 'Open' }))
        const dialog = screen.getByRole('dialog')

        await user.click(screen.getByText('2 tickets move to To Do.'))
        expect(dialog).toBeInTheDocument()

        await user.click(dialog.parentElement!)
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })

    it('does not confirm while the confirm is disabled', async () => {
        const onConfirm = vi.fn()
        render(() => <Harness onConfirm={onConfirm} withField confirmDisabled />)
        const user = userEvent.setup()
        await user.click(screen.getByRole('button', { name: 'Open' }))

        expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled()
        await user.keyboard('{Enter}')

        expect(onConfirm).not.toHaveBeenCalled()
    })
})

// LKIT-53: a form holding typed words asks before Escape or Cancel throws them away,
// and a click outside does nothing.
describe('Modal with words to lose', () => {
    function Form() {
        const [open, setOpen] = createSignal(true)
        const [text, setText] = createSignal('')
        return (
            <Show when={open()} fallback={<p>Closed</p>}>
                <Modal
                    title="New ticket"
                    confirm="Create ticket"
                    discard={text().trim() !== '' ? 'Discard this ticket?' : undefined}
                    onConfirm={() => setOpen(false)}
                    onCancel={() => setOpen(false)}
                >
                    <Input label="Title" value={text()} onInput={setText} />
                </Modal>
            </Show>
        )
    }

    it('asks before Escape closes it, and Keep editing goes back to the words', async () => {
        const user = userEvent.setup()
        render(() => <Form />)
        const field = screen.getByLabelText('Title')
        await user.type(field, 'Half a ticket')
        await user.keyboard('{Escape}')

        const question = screen.getByRole('dialog', { name: 'Discard this ticket?' })
        expect(question).toHaveAccessibleDescription('What you typed will be lost.')
        expect(within(question).getByRole('button', { name: 'Keep editing' })).toHaveFocus()
        await user.click(within(question).getByRole('button', { name: 'Keep editing' }))

        await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Discard this ticket?' })).not.toBeInTheDocument())
        expect(screen.getByLabelText('Title')).toHaveValue('Half a ticket')
        expect(screen.getByLabelText('Title')).toHaveFocus()
    })

    it('makes the form inert while the question is open: one modal dialog at a time', async () => {
        const user = userEvent.setup()
        render(() => <Form />)
        const dialog = screen.getByRole('dialog', { name: 'New ticket' })
        await user.type(screen.getByLabelText('Title'), 'Half a ticket')
        await user.keyboard('{Escape}')

        const question = screen.getByRole('dialog', { name: 'Discard this ticket?' })
        expect(dialog.closest('[inert]')).not.toBeNull()
        expect(question.closest('[inert]')).toBeNull()
        await user.click(within(question).getByRole('button', { name: 'Keep editing' }))

        await waitFor(() => expect(dialog.closest('[inert]')).toBeNull())
        expect(screen.getByLabelText('Title')).toHaveFocus()
    })

    it('asks before Cancel closes it, and Discard closes both', async () => {
        const user = userEvent.setup()
        render(() => <Form />)
        await user.type(screen.getByLabelText('Title'), 'Half a ticket')
        await user.click(screen.getByRole('button', { name: 'Cancel' }))
        const question = screen.getByRole('dialog', { name: 'Discard this ticket?' })
        await user.click(within(question).getByRole('button', { name: 'Discard' }))

        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
        expect(screen.getByText('Closed')).toBeInTheDocument()
    })

    it('does nothing on a click outside while it holds words, and closes at once when empty', async () => {
        const user = userEvent.setup()
        render(() => <Form />)
        const dialog = screen.getByRole('dialog', { name: 'New ticket' })
        await user.type(screen.getByLabelText('Title'), 'x')
        await user.click(dialog.parentElement!)
        expect(dialog).toBeInTheDocument()
        expect(screen.queryByRole('dialog', { name: 'Discard this ticket?' })).not.toBeInTheDocument()

        await user.type(screen.getByLabelText('Title'), '{Backspace}')
        await user.keyboard('{Escape}')
        expect(screen.getByText('Closed')).toBeInTheDocument()
    })
})
