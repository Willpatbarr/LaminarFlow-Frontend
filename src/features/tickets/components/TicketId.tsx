import { Show } from 'solid-js'

import { sync, ticketIdentifier, type Ticket } from '@/sync'

import './TicketId.css'

type TicketIdProps = {
    ticket: Pick<Ticket, 'project_id' | 'number'>
    /** In a column of rows: take the room of a three-digit number, so the titles
     *  after LAU-9 and LAU-32 start at the same place. A ticket not numbered yet
     *  then keeps that room empty. */
    aligned?: boolean
    /** On the ticket's own page: the size of a cell's text and less quiet. */
    page?: boolean
    /** For a row's `aria-describedby`. */
    id?: string
    class?: string
}

// A ticket's id as people say it (LAU-12), in the quiet style it has beside a
// title (the Swift app's `TicketIdentifier`). Put together from the project's
// key when drawn, so it follows a change of key. Nothing at all until the server
// has numbered the ticket: one made offline shows its id when the server's copy
// lands.
export function TicketId(props: TicketIdProps) {
    const text = () => ticketIdentifier(props.ticket)
    const key = () => sync.projects.find((project) => project.id === props.ticket.project_id)?.key ?? null
    // The widest id of a project under a thousand tickets; a longer one is wider anyway.
    const room = () => `${key()}-000`
    // Class names go out as template literals: the pinned compiler wraps any other
    // dynamic `class` in a `readShallow` the pinned runtime lacks (src/components/README.md).
    const classes = (extra: string) =>
        ['ticket-id', props.page ? 't-cell ticket-id--page' : 't-meta', extra, props.class].filter(Boolean).join(' ')

    return (
        <Show
            when={props.aligned && key()}
            fallback={
                <Show when={text()}>
                    {(shown) => (
                        <span class={`${classes('')}`} id={props.id} data-ticket-id={shown()}>
                            {shown()}
                        </span>
                    )}
                </Show>
            }
        >
            <span
                class={`${classes(text() ? 'ticket-id--aligned' : 'ticket-id--aligned ticket-id--blank')}`}
                id={text() ? props.id : undefined}
                data-ticket-id={text() ?? undefined}
            >
                <span class="ticket-id__room" aria-hidden="true">
                    {room()}
                </span>
                <Show when={text()}>{(shown) => <span class="ticket-id__text">{shown()}</span>}</Show>
            </span>
        </Show>
    )
}
