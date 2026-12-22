import { expect, fields, newAccount, openProject, projectOf, serverCreate, signedInAs, test } from './support/app'

// LAM-218: on a tablet the expanded sidebar floats over the page. It shuts when you
// go somewhere, click away or press Escape, and the rail names its icons on hover/focus.
test.use({ viewport: { width: 1024, height: 768 } })

test('the tablet overlay shuts on navigation, an outside click and Escape; the rail has tooltips', async ({
    page,
    context,
    baseURL,
}) => {
    const account = await newAccount('tablet-nav')
    const world = await projectOf(account)
    await signedInAs(context, account, baseURL!)
    await openProject(page, world)

    const rail = page.locator('aside.side-nav')
    await expect(rail).toHaveClass(/side-nav--collapsed/)

    // Tooltips: hover and keyboard focus.
    await rail.getByRole('link', { name: 'Documents' }).hover()
    await expect(page.locator('.side-nav__tip')).toHaveText('Documents')
    await rail.getByRole('link', { name: 'Epics' }).focus()
    await expect(page.locator('.side-nav__tip')).toHaveText('Epics')
    await page.keyboard.press('Escape')
    await expect(page.locator('.side-nav__tip')).toHaveCount(0)

    const expand = page.getByRole('button', { name: 'Expand sidebar' })
    const shut = async () => expect(rail).toHaveClass(/side-nav--collapsed/)

    // Navigation.
    await expand.click()
    await expect(rail).not.toHaveClass(/side-nav--collapsed/)
    await rail.getByRole('link', { name: 'Settings' }).click()
    await expect(page).toHaveURL(/\/settings/)
    await shut()

    // Outside click.
    await expand.click()
    await expect(rail).not.toHaveClass(/side-nav--collapsed/)
    await page.mouse.click(780, 300)
    await shut()

    // Escape returns focus to the button that reopens it.
    await expand.click()
    await rail.getByRole('link', { name: 'Documents' }).focus()
    await page.keyboard.press('Escape')
    await shut()
    await expect(expand).toBeFocused()

    // The choice itself was never rewritten by closing.
    expect(await page.evaluate(() => localStorage.getItem('lf-side-nav-collapsed'))).toBe('0')
})

// LFW-79: the first tap or click beside the overlay only shuts it; the row under it stays shut.
test.describe('with touch', () => {
    test.use({ viewport: { width: 768, height: 1024 }, hasTouch: true })

    test('a tap or click outside the overlay does not open the ticket under it', async ({ page, context, baseURL }) => {
        const account = await newAccount('tablet-tap')
        const world = await projectOf(account)
        const ticket = await serverCreate(account, world.projectId, fields('Under the overlay'))
        await signedInAs(context, account, baseURL!)
        await openProject(page, world)
        const rail = page.locator('aside.side-nav')
        const row = page.getByRole('link', { name: 'Under the overlay' })
        await expect(row).toBeVisible()

        const box = (await row.boundingBox())!
        const [x, y] = [600, box.y + box.height / 2]
        for (const press of [() => page.touchscreen.tap(x, y), () => page.mouse.click(x, y)]) {
            await page.getByRole('button', { name: 'Expand sidebar' }).click()
            await expect(rail).not.toHaveClass(/side-nav--collapsed/)
            await press()
            await expect(rail).toHaveClass(/side-nav--collapsed/)
            await expect(page).not.toHaveURL(/[?&]ticket=/)
        }

        // The same tap with the overlay gone does open it, so there was something to open.
        await page.touchscreen.tap(x, y)
        await expect(page).toHaveURL(new RegExp(`[?&]ticket=${ticket.id}`))
    })
})

test('expanded and collapsed, the nav links and Create buttons have names', async ({ page, context, baseURL }) => {
    const account = await newAccount('tablet-names')
    const world = await projectOf(account)
    await signedInAs(context, account, baseURL!)
    await openProject(page, world)
    const rail = page.locator('aside.side-nav')
    for (const state of ['collapsed', 'expanded']) {
        if (state === 'expanded') await page.getByRole('button', { name: 'Expand sidebar' }).click()
        for (const el of await rail.locator('nav a[href], nav button').all()) {
            expect((await el.getAttribute('aria-label'))?.trim(), state).toBeTruthy()
        }
    }
})
