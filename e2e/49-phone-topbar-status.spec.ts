import { expect, fields, newAccount, openProject, openTicket, projectOf, serverCreate, signedInAs, test } from './support/app'
import type { Locator, Page } from '@playwright/test'

// LFW-98: on a phone, the top bar's "changes need attention" text made every page
// wider than the screen, so sheets and dialogs opened partly off it. A touch phone
// (isMobile), as in DevTools device mode: there the page widens to its content.
test.use({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true })

const pageWidth = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth)

/** Waits for `target` to settle inside the screen: a sheet slides in, so one
 *  early measure would catch it on its way. */
const inside = async (page: Page, target: Locator, what: string) => {
    const viewport = page.viewportSize()!
    await expect
        .poll(async () => {
            const box = await target.boundingBox()
            if (!box) return 'not on screen'
            const out = []
            if (box.x < 0) out.push(`left ${box.x}`)
            if (box.x + box.width > viewport.width) out.push(`right ${box.x + box.width}`)
            if (box.y + box.height > viewport.height) out.push(`bottom ${box.y + box.height}`)
            return out.join(', ') || 'inside'
        }, { message: `${what} is inside the screen` })
        .toBe('inside')
}

test('with changes needing attention the page stays phone-wide, and the View sheet and New ticket dialog fit', async ({
    page,
    context,
    baseURL,
}) => {
    const account = await newAccount('phone-status')
    const world = await projectOf(account)
    const first = await serverCreate(account, world.projectId, fields('First ticket', { status_id: world.statusIds[0] }))
    const second = await serverCreate(account, world.projectId, fields('Second ticket', { status_id: world.statusIds[0] }))
    await signedInAs(context, account, baseURL!)

    // Two edits the server refuses: the request is rewritten to a title over the limit.
    await page.route('**/api/v1/tickets/*', async (route) => {
        if (route.request().method() !== 'PUT') return route.fallback()
        const body = route.request().postDataJSON() as Record<string, unknown>
        await route.continue({ postData: JSON.stringify({ ...body, title: 'x'.repeat(201) }) })
    })
    for (const ticket of [first, second]) {
        await openTicket(page, ticket.id, ticket.id === first.id ? 'First ticket' : 'Second ticket')
        await page.getByLabel('Title').fill('Refused')
        await page.getByLabel('Title').press('Tab')
        await expect(page.getByLabel('Title')).toHaveAttribute('aria-invalid', 'true')
    }
    const status = page.locator('.app-shell__topbar').getByRole('button', { name: '2 changes need attention' })
    await expect(status).toBeVisible()

    // The status fits in the bar, the bar keeps the page name, and the page is phone-wide.
    expect(await pageWidth(page)).toBeLessThanOrEqual(375)
    await inside(page, status, 'the top bar status')
    const title = (await page.locator('.app-shell__title').boundingBox())!
    expect(title.width).toBeGreaterThan(40)

    // Tapping the status shows the changes in full, on screen.
    await status.click()
    const list = page.getByRole('list', { name: 'Changes not synced yet' })
    await expect(list).toBeVisible()
    await inside(page, list, 'the list of changes')
    await expect(list.getByRole('link', { name: 'Refused' })).toHaveCount(2)
    expect(await pageWidth(page)).toBeLessThanOrEqual(375)
    await status.click()

    await openProject(page, world)
    expect(await pageWidth(page)).toBeLessThanOrEqual(375)

    // The View sheet is on screen, Done included.
    await page.getByRole('button', { name: /^View/ }).click()
    const sheet = page.getByRole('dialog', { name: 'View' })
    await expect(sheet).toBeVisible()
    await inside(page, sheet, 'the View sheet')
    await page.keyboard.press('Escape')
    await expect(sheet).toHaveCount(0)

    // The New ticket dialog and its buttons are on screen.
    await page.getByRole('button', { name: 'New ticket' }).click()
    const dialog = page.getByRole('dialog', { name: 'New ticket' })
    await expect(dialog).toBeVisible()
    await inside(page, dialog.getByRole('button', { name: 'Create ticket' }), 'Create ticket')
    await inside(page, dialog.getByRole('button', { name: 'Cancel' }), 'Cancel')
    expect(await pageWidth(page)).toBeLessThanOrEqual(375)
})
