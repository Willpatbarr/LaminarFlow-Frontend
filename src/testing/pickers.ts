import { screen, within } from '@solidjs/testing-library'
import type userEvent from '@testing-library/user-event'

/*
┌─ testing ───────────────────────────────────────
│  pickProject: drives a ProjectPicker (LFW-3) the way a person does
├─ example ───────────────────────────────────────
│      await pickProject(user, 'Project', 'Core', 'Launch')   field → team → project
│      await pickProject(user, 'Project', 'Launch')           one team: straight to its projects
│      await pickProject(user, 'Project', 'All teams')
*/

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Opens the picker labelled `label` and presses each entry of `path` in turn: a team
 *  ("Core", whose button reads "Core, 2 projects"), then a project or "All projects in Core". */
export async function pickProject(
    user: ReturnType<typeof userEvent.setup>,
    label: string | HTMLElement,
    ...path: string[]
): Promise<void> {
    const field = typeof label === 'string' ? screen.getByLabelText(label) : label
    await user.click(field)
    // The panel is named by the field's label ("Project", "Team").
    const labelId = field.getAttribute('aria-labelledby')?.split(' ')[0] ?? ''
    const name = typeof label === 'string' ? label : (document.getElementById(labelId)?.textContent ?? '')
    const panel = await screen.findByRole('dialog', { name })
    for (const step of path) {
        await user.click(await within(panel).findByRole('button', { name: new RegExp(`^${escape(step)}(,|$)`) }))
    }
}

/** What a ProjectPicker field shows now ("Core › Launch", "All teams"). */
export function pickerValue(label: string): string {
    return screen.getByLabelText(label).textContent ?? ''
}
