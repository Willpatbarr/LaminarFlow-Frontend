import type { Page } from '@playwright/test'

import { connectionIs, expect, fields, newAccount, projectOf, serverCreate, signedInAs, signInThroughForm, test, unique, type Account } from './support/app'

// The dashboard (LFW-2) against the real server: it starts empty, takes a project and every
// kind of piece, moves and removes them, keeps them over a reload, and shows a change made
// in another browser or straight to the API (an agent) without a reload.

const panel = (page: Page, name: string) => page.getByRole('dialog', { name })

/** What the server holds, as the account reads it over the API. */
async function dashboardOf(account: Account) {
    const { data } = await account.api.GET('/api/v1/dashboard')
    return data!
}

test('starts empty, takes a project and each kind of piece, and keeps them', async ({ page, context, baseURL }) => {
    const owner = await newAccount('dash')
    const world = await projectOf(owner)
    const milestone = await owner.api.POST('/api/v1/milestones', { body: { project_id: world.projectId, name: unique('Beta'), target_date: '2027-01-14' } })
    const ticket = await serverCreate(owner, world.projectId, fields('Pinned ticket', { status_id: world.statusIds[0], milestone_id: milestone.data!.id } as never))
    await serverCreate(owner, world.projectId, fields('Second ticket', { status_id: world.statusIds[0] }))
    await signedInAs(context, owner, baseURL!)

    await page.goto('/')
    await expect(page).toHaveTitle('Dashboard · LaminarFlow')
    await connectionIs(page, 'Connected')
    // Empty: nothing but the way to add a project.
    await expect(page.getByRole('region')).toHaveCount(0)
    await page.getByRole('button', { name: 'Add a project' }).click()
    await panel(page, 'Add a project').getByRole('button', { name: new RegExp(world.projectName) }).click()

    const box = page.getByRole('region', { name: world.projectName })
    await expect(box).toBeVisible()
    const add = panel(page, `Add to ${world.projectName}`)

    // A count: it starts on the first status with unfinished tickets.
    await add.getByRole('button', { name: /Ticket count/ }).click()
    await expect(panel(page, 'Which status?').getByRole('radio', { name: new RegExp(world.statusNames[0]) })).toHaveAttribute('aria-checked', 'true')
    await page.getByRole('button', { name: 'Back to the pieces' }).click()
    await expect(box.getByRole('link', { name: `2 tickets in ${world.statusNames[0]}` })).toBeVisible()

    await add.getByRole('button', { name: /Ticket list/ }).click()
    await page.getByRole('button', { name: 'Back to the pieces' }).click()
    await add.getByRole('button', { name: /Milestone/ }).click()
    await page.getByRole('button', { name: 'Back to the pieces' }).click()
    await add.getByRole('button', { name: /Pin an item/ }).click()
    await panel(page, 'Pin what?').getByRole('button', { name: /Pinned ticket/ }).click()
    await page.getByRole('button', { name: 'Back to the pieces' }).click()

    // Full: the bigger pieces are greyed out.
    await expect(add.getByRole('button', { name: /Progress/ })).toBeDisabled()
    await expect(add.getByText('This box is full. Remove a piece to add another.')).toBeVisible()
    await expect(box.getByRole('button', { name: 'Move the ticket count earlier' })).toBeDisabled()

    // Move the pin first, take the list off.
    await box.getByRole('button', { name: 'Move the pin earlier' }).click()
    await box.getByRole('button', { name: 'Move the pin earlier' }).click()
    await box.getByRole('button', { name: 'Move the pin earlier' }).click()
    await box.getByRole('button', { name: 'Remove the ticket list' }).click()
    await expect(add.getByRole('button', { name: /Progress/ })).toBeEnabled()
    await add.getByRole('button', { name: /Progress/ }).click()
    await page.getByRole('button', { name: 'Back to the pieces' }).click()
    await page.getByRole('button', { name: 'Done', exact: true }).click()

    const pieces = ['pin', 'count', 'milestone', 'progress']
    await expect.poll(async () => (await dashboardOf(owner)).projects[0]?.pieces.map((one) => one.kind)).toEqual(pieces)

    // Kept: a reload shows the same, and each tile opens what it shows.
    await page.reload()
    await expect(box.getByRole('link', { name: new RegExp(`Pinned ticket`) })).toHaveAttribute('href', `/tickets/${ticket.id}`)
    await expect(box.getByRole('link', { name: `2 tickets in ${world.statusNames[0]}` })).toBeVisible()
    await expect(box.getByRole('link', { name: /, 1 left, 14 Jan 2027$/ })).toHaveAttribute('href', `/milestones/${milestone.data!.id}`)
    await box.getByRole('link', { name: /Pinned ticket/ }).click()
    await expect(page).toHaveURL(`/tickets/${ticket.id}`)
})

test('a second browser, and a change made straight to the API, show at once', async ({ page, context, baseURL, browser }) => {
    const owner = await newAccount('dash')
    const world = await projectOf(owner)
    await signedInAs(context, owner, baseURL!)
    await page.goto('/')
    await connectionIs(page, 'Connected')

    const other = await browser.newContext()
    await signedInAs(other, owner, baseURL!)
    const second = await other.newPage()
    await second.goto('/')
    await connectionIs(second, 'Connected')

    // Made in the first browser: the second shows it with no reload.
    await page.getByRole('button', { name: 'Add a project' }).click()
    await panel(page, 'Add a project').getByRole('button', { name: new RegExp(world.projectName) }).click()
    await panel(page, `Add to ${world.projectName}`).getByRole('button', { name: /Ticket count/ }).click()
    await page.keyboard.press('Escape')
    await expect(second.getByRole('region', { name: world.projectName }).getByRole('link', { name: /tickets? in/ })).toBeVisible()

    // An agent's change, straight to the API: both show it.
    const changed = await owner.api.POST('/api/v1/dashboard/changes', {
        body: { changes: [{ do: 'set_project', project_id: world.projectId, symbol: 'star.fill', hue: 'rust' }, { do: 'remove_project', project_id: world.projectId }] },
    })
    expect(changed.response.ok).toBe(true)
    await expect(page.getByRole('region', { name: world.projectName })).toHaveCount(0)
    await expect(second.getByRole('region', { name: world.projectName })).toHaveCount(0)
    await other.close()
})

test('an old link to the ticket list lands on /tickets with what it carried, after signing in too', async ({ page }) => {
    const owner = await newAccount('dash')
    await projectOf(owner)
    await page.goto('/?group=status&sort=title')
    await expect(page).toHaveURL(/\/login\?returnTo=/)
    await signInThroughForm(page, owner)
    // What it carried, and then the remembered team (LFW-3), which the old link did not name.
    await expect(page).toHaveURL(/\/tickets\?group=status&sort=title&team=[^&]+$/)
    await expect(page.getByRole('heading', { name: 'Tickets', level: 1 })).toBeVisible()
})

test('an edit made offline shows at once and reaches the server when the connection is back', async ({ page, context, baseURL }) => {
    const owner = await newAccount('dash')
    const world = await projectOf(owner)
    await signedInAs(context, owner, baseURL!)
    await page.goto('/')
    await connectionIs(page, 'Connected')
    // The first list has landed: the project is there to pick.
    await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible()
    await expect(page.getByRole('complementary').getByRole('link', { name: world.projectName })).toBeVisible()

    await context.setOffline(true)
    await connectionIs(page, 'Offline')
    await page.getByRole('button', { name: 'Add a project' }).click()
    await panel(page, 'Add a project').getByRole('button', { name: new RegExp(world.projectName) }).click()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('region', { name: world.projectName })).toBeVisible()
    expect((await dashboardOf(owner)).projects).toEqual([])

    await context.setOffline(false)
    await connectionIs(page, 'Connected')
    await expect.poll(async () => (await dashboardOf(owner)).projects.map((box) => box.project_id)).toEqual([world.projectId])
})
