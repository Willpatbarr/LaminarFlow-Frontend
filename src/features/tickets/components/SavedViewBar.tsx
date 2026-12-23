import { createSignal, Show } from 'solid-js'

import { Banner } from '@/components/ui/Banner'
import { can, denial } from '@/features/auth'
import { Button } from '@/components/ui/Button'
import { PageActions } from '@/components/ui/PageLayout'
import { canEditSavedView, createSavedView, savedViewById, updateSavedView, type SavedView } from '@/sync'

import type { ListViewConfig } from '../listView/config'
import { isChanged, toSavedConfig } from '../savedViews/savedView'
import { SaveViewDialog } from './SaveViewDialog'
import './tickets.css'

/*
┌─ tickets ───────────────────────────────────────
│  SavedViewBar: "Save view", and the saved view this screen came from (LAM-118)
├─ out ───────────────────────────────────────────
│      SavedViewBar   <SavedViewBar layout={…} config={…} viewId={…} … />
├─ example ───────────────────────────────────────
│      opened from the sidebar, then a filter added  →  "“Bugs” has changed."  [Save changes] [Revert]
*/
// A controlled bar: the list and the board each own where their setup lives (the
// address), and tell this the setup they show now. It owns nothing but the
// dialog. The view it compares against is the one named by `view=` in the
// address, if it is a view of this kind of screen and still exists.
type SavedViewBarProps = {
    layout: SavedView['layout']
    /** The setup the screen shows now. */
    config: ListViewConfig
    /** `view=` from the address. */
    viewId: string | null
    accountId: string
    /** Null under All teams: the dialog asks for the team (LFW-3). */
    teamId: string | null
    /** Null for a view of the whole team (or of several projects). */
    projectId: string | null
    /** The board on screen; set exactly for `layout: board`. */
    boardId?: string
    /** Controlled use: the owner puts "Save view" where it likes (the phone's ⋯
     *  menu, LAM-212) and opens the dialog by setting this. Omit both for the
     *  bar to draw its own "Save view" button in the page header. */
    saving?: boolean
    onSavingChange?: (saving: boolean) => void
    /** A new view was saved: the screen now belongs to it. */
    onSaved: (view: SavedView) => void
    /** Put the screen back to what the view saved. */
    onRevert: (view: SavedView) => void
}

export function SavedViewBar(props: SavedViewBarProps) {
    const [ownSaving, setOwnSaving] = createSignal(false)
    const controlled = () => props.onSavingChange !== undefined
    const saving = () => (controlled() ? props.saving === true : ownSaving())
    const setSaving = (next: boolean) => (controlled() ? props.onSavingChange?.(next) : setOwnSaving(next))

    // A view of the other kind of screen (or another board) is not this
    // screen's to compare with.
    const view = () => {
        const found = props.viewId ? savedViewById(props.viewId) : undefined
        if (!found || found.layout !== props.layout) return undefined
        return found.layout === 'board' && found.board_id !== props.boardId ? undefined : found
    }
    const changed = () => {
        const found = view()
        return found !== undefined && isChanged(found, props.config)
    }

    const [announcement, setAnnouncement] = createSignal('')
    let name: HTMLParagraphElement | undefined

    async function saveChanges(found: SavedView) {
        // "Save changes" goes away with its bar: the view's name takes the focus (LFW-107).
        name?.focus()
        // Emptied first, so that a second save is announced too.
        setAnnouncement('')
        const saved = await updateSavedView(found.id, { config: toSavedConfig(props.config, props.layout) })
        if (saved) setAnnouncement('View saved.')
    }

    async function save(input: { name: string; is_shared: boolean; team_id?: string }) {
        setSaving(false)
        setAnnouncement('')
        const created = await createSavedView({
            team_id: input.team_id ?? props.teamId!,
            project_id: props.projectId,
            board_id: props.layout === 'board' ? (props.boardId ?? null) : null,
            layout: props.layout,
            name: input.name,
            is_shared: input.is_shared,
            config: toSavedConfig(props.config, props.layout),
        })
        props.onSaved(created)
        setAnnouncement('View saved.')
    }

    return (
        <div class="saved-view-bar">
            {/* The button is in the page header, at the window's right edge (LAM-201). */}
            <Show when={!controlled()}>
                <PageActions>
                    <Button
                        variant="secondary"
                        disabledReason={denial('ticket:write', 'save views')}
                        onClick={() => setSaving(true)}
                    >
                        Save view
                    </Button>
                </PageActions>
            </Show>
            <Show when={view()}>
                {(found) => (
                    <div class="saved-view-bar__row">
                        <p
                            ref={(el) => {
                                name = el
                            }}
                            class="saved-view-bar__name t-meta"
                            tabindex="-1"
                        >
                            Saved view: <strong>{found().name}</strong> ({found().is_shared ? 'team' : 'private'})
                        </p>
                    </div>
                )}
            </Show>
            <Show when={changed() ? view() : undefined}>
                {(found) => (
                    <Banner role="status">
                        <span>“{found().name}” has changed.</span>{' '}
                        <Show when={can('ticket:write') && canEditSavedView(found(), props.accountId)}>
                            <button
                                type="button"
                                class="saved-view-bar__link"
                                onClick={() => void saveChanges(found())}
                            >
                                Save changes
                            </button>{' '}
                        </Show>
                        <button type="button" class="saved-view-bar__link" onClick={() => props.onRevert(found())}>
                            Revert
                        </button>
                    </Banner>
                )}
            </Show>
            <div class="visually-hidden" aria-live="polite" aria-atomic="true">
                {announcement()}
            </div>
            <Show when={saving()}>
                <SaveViewDialog
                    layout={props.layout}
                    askTeam={props.teamId === null}
                    onSave={(input) => void save(input)}
                    onCancel={() => setSaving(false)}
                />
            </Show>
        </div>
    )
}
