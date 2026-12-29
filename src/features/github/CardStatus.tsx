import { Show } from 'solid-js'

import { StatusPill } from '@/components/ui/StatusPill'

import type { Summary } from './api'
import { ciLook, pullLabel } from './status'
import './status.css'

/*
┌─ github ────────────────────────────────────────
│  a board card's pull request and CI
├─ out ───────────────────────────────────────────
│      CardStatus   <CardStatus status={…} />   nothing when there is neither
*/
// Words, not links: the card is dragged by its whole face, and the ticket's page has the links.
export function CardStatus(props: { status: Summary | undefined }) {
    return (
        <>
            <Show when={props.status?.pull}>
                {(pull) => (
                    <span class="t-meta github-card__pull">
                        <span class="visually-hidden">Pull request </span>
                        {pullLabel(pull())}
                    </span>
                )}
            </Show>
            <Show when={ciLook(props.status?.ci ?? 'none')}>
                {(look) => <StatusPill label={look().label} hue={look().hue} active={look().active} />}
            </Show>
        </>
    )
}
