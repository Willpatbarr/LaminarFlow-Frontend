import { createSignal, Show, untrack } from 'solid-js'

import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { Select } from '@/components/ui/Select'
import { CATEGORIES } from '@/features/tickets/components/StatusEditor'
import { nameCount, overMessage } from '@/features/tickets/limits'
import { COLOURS, hueFor } from '@/features/tickets/statusLook'
import type { Status } from '@/sync'

import { firstColumn, type ColumnDraft } from './columns'

/*
┌─ teams ─────────────────────────────────────────
│  the questions team settings' board asks. They change nothing themselves.
├─ out ───────────────────────────────────────────
│      ColumnDialog         a new column's name, or another for one there is
│      DeleteColumnDialog   where its statuses go
│      StatusDialog         a new status, or everything about one there is
*/

const NEEDS_NAME = 'Enter a name.'

/** The name field's state: what is wrong with it shows once someone tried to save. */
function createName(start: string) {
    const [name, setName] = createSignal(start)
    const [tried, setTried] = createSignal(false)
    const wrong = () => overMessage('Name', nameCount(name())) ?? (name().trim() === '' ? NEEDS_NAME : undefined)
    return {
        name,
        setName,
        error: () => (tried() || name().trim() !== '' ? wrong() : undefined),
        /** The trimmed name, or null with the reason shown. */
        take: () => {
            setTried(true)
            return wrong() ? null : name().trim()
        },
    }
}

type ColumnDialogProps = {
    /** The name it has. Left out for a new column. */
    name?: string
    onSave: (name: string) => void
    onClose: () => void
}

export function ColumnDialog(props: ColumnDialogProps) {
    const field = createName(untrack(() => props.name ?? ''))
    return (
        <Modal
            title={props.name === undefined ? 'Add a column' : `Rename “${props.name}”`}
            consequence="It changes on every board in this team."
            confirm={props.name === undefined ? 'Add column' : 'Rename'}
            onConfirm={() => {
                const name = field.take()
                if (name !== null) props.onSave(name)
            }}
            onCancel={props.onClose}
        >
            <Input label="Column name" value={field.name()} onInput={field.setName} error={field.error()} />
        </Modal>
    )
}

type DeleteColumnDialogProps = {
    name: string
    /** How many statuses it holds. */
    count: number
    others: ColumnDraft[]
    onDelete: (to: string) => void
    onClose: () => void
}

export function DeleteColumnDialog(props: DeleteColumnDialogProps) {
    const [to, setTo] = createSignal(untrack(() => firstColumn(props.others)?.key ?? ''))
    return (
        <Modal
            title={`Delete “${props.name}”`}
            consequence={`${props.count === 1 ? 'Its status moves' : `Its ${props.count} statuses move`} to the column you pick. Tickets keep their status.`}
            confirm="Delete column"
            destructive
            onConfirm={() => props.onDelete(to())}
            onCancel={props.onClose}
        >
            <Select label="Move statuses to" value={to()} options={props.others.map((column) => ({ value: column.key, label: column.name }))} onChange={setTo} />
        </Modal>
    )
}

/** `index` is its place in the column. */
export type StatusChoice = { name: string; color: string; category: Status['category']; column: string; index: number }

type StatusDialogProps = {
    /** Left out for a new one. */
    status?: Status
    /** Where it may go, with how many other statuses each holds. Empty: not asked. */
    columns: { key: string; name: string; others: number }[]
    column: string
    /** Its place now. Left out: the end. */
    index?: number
    onSave: (choice: StatusChoice) => void
    onDelete?: () => void
    onClose: () => void
}

export function StatusDialog(props: StatusDialogProps) {
    const field = createName(untrack(() => props.status?.name ?? ''))
    const [color, setColor] = createSignal<string>(untrack(() => (props.status ? hueFor(props.status.color) : COLOURS[0].value)))
    const [category, setCategory] = createSignal<string>(untrack(() => props.status?.category ?? CATEGORIES[0].value))
    const [column, setColumn] = createSignal(untrack(() => props.column))
    // Null: the end of whichever column is picked.
    const [index, setIndex] = createSignal<number | null>(untrack(() => props.index ?? null))
    const others = () => props.columns.find((one) => one.key === column())?.others ?? 0
    const place = () => Math.min(index() ?? others(), others())

    return (
        <Modal
            title={props.status ? `Edit “${props.status.name}”` : 'Add a status'}
            confirm={props.status ? 'Save' : 'Add status'}
            onConfirm={() => {
                const name = field.take()
                if (name !== null) props.onSave({ name, color: color(), category: category() as Status['category'], column: column(), index: place() })
            }}
            onCancel={props.onClose}
        >
            <Input label="Status name" value={field.name()} onInput={field.setName} error={field.error()} />
            <Select label="Type" value={category()} options={CATEGORIES} onChange={setCategory} />
            <Select label="Colour" value={color()} options={COLOURS} onChange={setColor} />
            <Show when={props.columns.length > 0}>
                <Select
                    label="Column"
                    value={column()}
                    options={props.columns.map((one) => ({ value: one.key, label: one.name }))}
                    onChange={(key) => {
                        setColumn(key)
                        setIndex(key === props.column ? (props.index ?? null) : null)
                    }}
                />
                <Show when={others() > 0}>
                    <Select
                        label="Place in the column"
                        value={String(place())}
                        options={Array.from({ length: others() + 1 }, (_, at) => ({
                            value: String(at),
                            label: at === 0 ? 'First' : at === others() ? 'Last' : `${at + 1} of ${others() + 1}`,
                        }))}
                        onChange={(at) => setIndex(Number(at))}
                    />
                </Show>
            </Show>
            <Show when={props.onDelete}>
                <div>
                    <Button variant="ghost" size="sm" onClick={() => props.onDelete?.()}>
                        Delete status
                    </Button>
                </div>
            </Show>
        </Modal>
    )
}
