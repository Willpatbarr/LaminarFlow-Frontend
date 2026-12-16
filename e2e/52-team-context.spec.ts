import type { Page } from '@playwright/test'

import { expect, newAccount, pickProject, serverCreate, fields, signedInAs, test, unique, type Account } from './support/app'

// LFW-3: the team (or All teams) and project a person picked carries between pages and
// is remembered; every page and "new …" form starts on it; projects are picked team
// first. Two teams, each with projects, documents and tickets, on the real stack.

// Screenshots for the review, only when asked for: LFW3_SHOTS=<folder>.
const shots = process.env.LFW3_SHOTS
async function shot(page: Page, name: string) {
    if (!shots) return
    // No fade caught halfway: motion is reduced for the picture, and the frame settles first.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.waitForTimeout(300)
    await page.screenshot({ path: `${shots}/${name}.png`, fullPage: false })
}

type Team = { id: string; name: string; projects: { id: string; name: string }[]; statusIds: string[] }

async function team(owner: Account, label: string, projects: string[]): Promise<Team> {
    const made = await owner.api.POST('/api/v1/teams', { body: { workspace_id: owner.workspaceId, name: unique(label), bare: false } })
    expect(made.response.ok).toBe(true)
    const out: Team = {
        id: made.data!.id,
        name: made.data!.name,
        projects: [],
        statusIds: [...(made.data!.statuses ?? [])].sort((a, b) => a.position - b.position).map((s) => s.id),
    }
    for (const name of projects) {
        const project = await owner.api.POST('/api/v1/projects', { body: { team_id: out.id, name: unique(name), bare: false } })
        expect(project.response.ok).toBe(true)
        out.projects.push({ id: project.data!.id, name: project.data!.name })
    }
    return out
}

async function document(owner: Account, title: string, where: { team_id: string } | { project_id: string }) {
    const made = await owner.api.POST('/api/v1/documents', {
        params: { header: { 'Idempotency-Key': crypto.randomUUID() } },
        body: { title, type: 'normal', body: { content: 'x' }, ...where },
    })
    expect(made.response.ok).toBe(true)
}

async function twoTeams(owner: Account) {
    const red = await team(owner, 'Red team', ['Apple', 'Cherry'])
    const blue = await team(owner, 'Blue team', ['Sky'])
    await document(owner, 'Red handbook', { team_id: red.id })
    await document(owner, 'Apple spec', { project_id: red.projects[0].id })
    await document(owner, 'Blue handbook', { team_id: blue.id })
    await document(owner, 'Sky spec', { project_id: blue.projects[0].id })
    await serverCreate(owner, red.projects[0].id, fields('Apple ticket', { status_id: red.statusIds[0] }))
    await serverCreate(owner, red.projects[1].id, fields('Cherry ticket', { status_id: red.statusIds[1] }))
    await serverCreate(owner, blue.projects[0].id, fields('Sky ticket', { status_id: blue.statusIds[0] }))
    for (const [project, name] of [
        [red.projects[0].id, 'Apple epic'],
        [blue.projects[0].id, 'Sky epic'],
    ]) {
        expect((await owner.api.POST('/api/v1/epics', { body: { project_id: project, name, description: '' } })).response.ok).toBe(true)
    }
    return { red, blue }
}

const teamPicker = (page: Page) => page.getByRole('combobox', { name: 'Team', exact: true })
const documents = (page: Page) => page.getByRole('list', { name: 'Documents' })

test('a picked team carries through every page, survives a reload, and gives way to a filter and a shared link', async ({
    page,
    context,
    baseURL,
}) => {
    const owner = await newAccount('context')
    const { red, blue } = await twoTeams(owner)
    await signedInAs(context, owner, baseURL!)

    // Pick Red in the sidebar, from the dashboard: its page opens.
    await page.goto('/')
    await expect(teamPicker(page)).toBeVisible()
    await expect(teamPicker(page).getByRole('option').first()).toHaveText('All teams')
    await teamPicker(page).selectOption({ label: red.name })
    await expect(page).toHaveURL(new RegExp(`/teams/${red.id}$`))
    await shot(page, 'context-team-picker')

    // Documents: Red's own and its projects', not Blue's.
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Documents' }).click()
    await expect(page).toHaveURL(new RegExp(`/documents\\?team=${red.id}$`))
    await expect(documents(page).getByRole('link', { name: 'Red handbook' })).toBeVisible()
    await expect(documents(page).getByRole('link', { name: 'Apple spec' })).toBeVisible()
    await expect(documents(page).getByRole('link', { name: 'Blue handbook' })).toHaveCount(0)
    await expect(documents(page).getByRole('link', { name: 'Sky spec' })).toHaveCount(0)
    await shot(page, 'context-documents-team')

    // The other pages start on Red too.
    for (const [link, path] of [
        ['Tickets', '/tickets'],
        ['Epics', '/epics'],
        ['Sprints', '/sprints'],
        ['Milestones', '/milestones'],
        ['Views', '/views'],
    ] as const) {
        await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: link, exact: true }).click()
        await expect(page).toHaveURL(new RegExp(`${path}\\?team=${red.id}$`))
    }
    await page.goto('/tickets')
    await expect(page.getByRole('link', { name: /Apple ticket/ })).toBeVisible()
    await expect(page.getByRole('link', { name: /Cherry ticket/ })).toBeVisible()
    await expect(page.getByRole('link', { name: /Sky ticket/ })).toHaveCount(0)

    // A reload keeps it.
    await page.reload()
    await expect(page).toHaveURL(new RegExp(`/tickets\\?team=${red.id}$`))
    await expect(page.getByRole('link', { name: /Cherry ticket/ })).toBeVisible()

    // The page's own filter is not fought: Apple stays, and carries to Documents.
    await pickProject(page, 'Project', red.projects[0].name)
    await expect(page).toHaveURL(new RegExp(`/tickets\\?team=${red.id}&project=${red.projects[0].id}$`))
    await expect(page.getByRole('link', { name: /Cherry ticket/ })).toHaveCount(0)
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Documents' }).click()
    await expect(page).toHaveURL(new RegExp(`/documents\\?team=${red.id}&project=${red.projects[0].id}$`))
    await expect(documents(page).getByRole('link', { name: 'Apple spec' })).toBeVisible()
    await expect(documents(page).getByRole('link', { name: 'Red handbook' })).toHaveCount(0)

    // A shared link to Blue wins over the pick, and Back returns to Red's Apple.
    await page.goto(`/documents?team=${blue.id}`)
    await expect(documents(page).getByRole('link', { name: 'Blue handbook' })).toBeVisible()
    await expect(documents(page).getByRole('link', { name: 'Apple spec' })).toHaveCount(0)
    await expect(teamPicker(page)).toHaveValue(blue.id)
    await page.goBack()
    await expect(page).toHaveURL(new RegExp(`/documents\\?team=${red.id}&project=${red.projects[0].id}$`))
    await expect(documents(page).getByRole('link', { name: 'Apple spec' })).toBeVisible()

    // A new tab starts on the newest pick (Red's Apple, set by going Back).
    const second = await context.newPage()
    await second.goto('/epics')
    await expect(second).toHaveURL(new RegExp(`/epics\\?team=${red.id}&project=${red.projects[0].id}$`))
    await expect(second.getByRole('link', { name: 'Apple epic' })).toBeVisible()
    await second.close()
})

test('All teams shows everything, groups by each team, and a new ticket asks for its project', async ({ page, context, baseURL }) => {
    const owner = await newAccount('context-all')
    const { red, blue } = await twoTeams(owner)
    await signedInAs(context, owner, baseURL!)

    await page.goto('/tickets')
    await expect(teamPicker(page)).toBeVisible()
    await teamPicker(page).selectOption({ label: 'All teams' })
    await expect(page).toHaveURL(/\/tickets\?team=all$/)
    await expect(page.getByRole('link', { name: /Sky ticket/ })).toBeVisible()
    await expect(page.getByRole('link', { name: /Apple ticket/ })).toBeVisible()
    // Grouped by status, each team's statuses their own groups.
    await expect(page.getByRole('region', { name: `To Do · ${red.name}` })).toBeVisible()
    await expect(page.getByRole('region', { name: `To Do · ${blue.name}` }).getByRole('link', { name: /Sky ticket/ })).toBeVisible()
    await shot(page, 'context-all-tickets')

    // The sidebar lists every team's projects under the team.
    const nav = page.getByRole('navigation', { name: 'Main' })
    await expect(nav.getByRole('list', { name: red.name, exact: true }).getByRole('link')).toHaveText([red.projects[0].name, red.projects[1].name])
    await expect(nav.getByRole('list', { name: blue.name, exact: true }).getByRole('link')).toHaveText([blue.projects[0].name])
    await shot(page, 'context-all-sidebar')

    await nav.getByRole('link', { name: 'Documents' }).click()
    await expect(page).toHaveURL(/\/documents\?team=all$/)
    for (const title of ['Red handbook', 'Apple spec', 'Blue handbook', 'Sky spec'])
        await expect(documents(page).getByRole('link', { name: title })).toBeVisible()

    // The project picker: teams first.
    await page.goto('/tickets')
    await expect(page).toHaveURL(/\/tickets\?team=all$/)
    await page.getByLabel('Project', { exact: true }).click()
    const panel = page.getByRole('dialog', { name: 'Project', exact: true })
    await expect(panel.getByRole('button', { name: 'All teams' })).toBeVisible()
    await expect(panel.getByRole('button', { name: `${red.name}, 2 projects` })).toBeVisible()
    await shot(page, 'context-project-picker')
    await page.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)

    // New ticket from All teams: nothing prefilled, it asks team then project.
    await page.getByRole('button', { name: 'New ticket' }).click()
    const dialog = page.getByRole('dialog', { name: 'New ticket' })
    await expect(dialog.getByLabel('Project', { exact: true })).toHaveText('Choose a project')
    await dialog.getByLabel('Title').fill('Made from all teams')
    await shot(page, 'context-new-ticket-all')
    await pickProject(dialog, 'Project', blue.name, blue.projects[0].name)
    await expect(dialog.getByLabel('Project', { exact: true })).toHaveText(`${blue.name} › ${blue.projects[0].name}`)
    await dialog.getByRole('button', { name: 'Create ticket' }).click()
    await expect(page).toHaveURL(/\/tickets\/[0-9a-f-]{36}$/)
    await expect
        .poll(async () => {
            const { data } = await owner.api.POST('/api/v1/tickets/list', {
                body: { limit: 50, filter: { op: 'and', conditions: [{ field: 'project', op: 'eq', value: blue.projects[0].id }] } },
            })
            return (data?.items ?? []).map((item) => item.title).sort()
        })
        .toEqual(['Made from all teams', 'Sky ticket'])
})

test.describe('at phone width', () => {
    test.use({ viewport: { width: 375, height: 812 } })

    test('the project picker is a bottom sheet, teams first, and picks', async ({ page, context, baseURL }) => {
        const owner = await newAccount('context-phone')
        const { red } = await twoTeams(owner)
        await signedInAs(context, owner, baseURL!)

        await page.goto('/epics?team=all')
        await expect(page.getByRole('link', { name: 'Sky epic' })).toBeVisible()
        await page.getByLabel('Project', { exact: true }).click()
        const sheet = page.getByRole('dialog', { name: 'Project', exact: true })
        await expect(sheet).toHaveAttribute('aria-modal', 'true')
        await shot(page, 'context-project-picker-375')
        await sheet.getByRole('button', { name: `${red.name}, 2 projects` }).click()
        await sheet.getByRole('button', { name: red.projects[0].name }).click()
        await expect(sheet).toHaveCount(0)
        await expect(page).toHaveURL(new RegExp(`/epics\\?team=${red.id}&project=${red.projects[0].id}$`))
        await expect(page.getByRole('link', { name: 'Apple epic' })).toBeVisible()
        await expect(page.getByRole('link', { name: 'Sky epic' })).toHaveCount(0)
    })
})

// The picker opened while the first lists are still on their way (a slow machine, or CI):
// it stays open, says it is loading, fills in and lands on the right level (LFW-3 follow-up).
test('the project picker opened during the first load stays open and fills in', async ({ page, context, baseURL }) => {
    const owner = await newAccount('context-slow')
    const { red, blue } = await twoTeams(owner)
    await signedInAs(context, owner, baseURL!)
    // Picked last time: Blue.
    await page.goto(`/documents?team=${blue.id}`)
    await expect(documents(page).getByRole('link', { name: 'Blue handbook' })).toBeVisible()

    // A fresh tab, with the first lists held back.
    const slow = await context.newPage()
    for (const list of ['teams', 'projects', 'documents']) {
        await slow.route(`**/api/v1/${list}/list`, async (route) => {
            await new Promise((resolve) => setTimeout(resolve, 1500))
            await route.continue()
        })
    }
    await slow.goto('/documents')
    await slow.getByLabel('Project', { exact: true }).click()
    const panel = slow.getByRole('dialog', { name: 'Project', exact: true })
    await expect(panel.getByRole('status')).toHaveText('Loading teams…')
    // The lists arrive: still open, on Blue's projects, its first item focused.
    await expect(panel.getByRole('button', { name: blue.projects[0].name })).toBeVisible()
    await expect(panel.getByRole('button', { name: `All projects in ${blue.name}` })).toBeFocused()
    await panel.getByRole('button', { name: 'Back to the teams' }).click()
    await panel.getByRole('button', { name: `${red.name}, 2 projects` }).click()
    await panel.getByRole('button', { name: red.projects[0].name }).click()
    await expect(panel).toHaveCount(0)
    await expect(slow).toHaveURL(new RegExp(`/documents\\?team=${red.id}&project=${red.projects[0].id}$`))
    await expect(documents(slow).getByRole('link', { name: 'Apple spec' })).toBeVisible()
    await slow.close()
})
