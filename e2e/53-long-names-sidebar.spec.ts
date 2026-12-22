import type { Locator } from '@playwright/test'

import { connectionIs, expect, listLoaded, newAccount, signedInAs, test, unique } from './support/app'

// LFW-58: a long team or project name in the sidebar is cut on one line, with the full
// name in a tooltip; in the phone drawer the row grows. Either way no row covers another.

/** Every row and heading of the nav, top to bottom, with how far its content reaches. */
async function expectNoOverlap(rail: Locator) {
    const problems = await rail.locator('nav').evaluate((nav) => {
        const out: string[] = []
        let bottom = -Infinity
        for (const el of nav.querySelectorAll<HTMLElement>('.side-nav__link, .side-nav__heading')) {
            const box = el.getBoundingClientRect()
            const label = el.querySelector('.side-nav__label')?.getBoundingClientRect() ?? box
            if (box.top < bottom - 0.5) out.push(`${el.textContent} starts above the end of the row before it`)
            if (label.top < box.top - 0.5 || label.bottom > box.bottom + 0.5) out.push(`${el.textContent} spills out of its row`)
            if (el.scrollWidth > el.clientWidth) out.push(`${el.textContent} is wider than its row`)
            bottom = box.bottom
        }
        return out
    })
    expect(problems).toEqual([])
}

test('long team and project names never overlap other rows in the sidebar', async ({ page, context, baseURL }) => {
    const account = await newAccount('longnames')
    const teamName = unique('weba Team One with a really very long name to test cutting off neatly')
    const projectName = unique('weba Proj Beta with a long name that should cut off in the sidebar')
    const team = (await account.api.POST('/api/v1/teams', {
        body: { workspace_id: account.workspaceId, name: teamName, bare: false },
    })).data!
    const project = await account.api.POST('/api/v1/projects', { body: { team_id: team.id, name: projectName, bare: false } })
    expect(project.response.ok).toBe(true)

    await signedInAs(context, account, baseURL!)
    await page.setViewportSize({ width: 1366, height: 900 })
    await page.goto('/tickets')
    await listLoaded(page)
    const rail = page.locator('aside.side-nav')

    // All teams: the team's name is also a heading over its projects.
    await expect(rail.getByRole('link', { name: projectName })).toBeVisible()
    await expectNoOverlap(rail)

    await rail.getByRole('combobox', { name: 'Team' }).selectOption(team.id)
    const create = rail.getByRole('button', { name: `New project in ${teamName}` })
    const link = rail.getByRole('link', { name: projectName })
    const tip = page.locator('.side-nav__tip')
    await expect(create).toBeVisible()
    for (const width of [1366, 1024]) {
        await page.setViewportSize({ width, height: 900 })
        if (width === 1024) await page.getByRole('button', { name: 'Expand sidebar' }).click()
        await expect(link).toBeVisible()
        await expectNoOverlap(rail)
        expect((await link.boundingBox())!.height).toBe(32)
        await link.hover()
        await expect(tip).toHaveText(projectName)
        // The whole name is inside the tooltip's box, and the box is on the screen.
        expect(await tip.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
        await expect(tip).toBeInViewport({ ratio: 1 })
        await create.hover()
        await expect(tip).toHaveText(`New project in ${teamName}`)
        await page.screenshot({ path: test.info().outputPath(`sidebar-${width}.png`) })
    }

    // Offline the create button is wrapped in its own tooltip; it is cut the same way.
    await page.setViewportSize({ width: 1366, height: 900 })
    await context.setOffline(true)
    await expect(create).toBeDisabled()
    await expectNoOverlap(rail)
    expect((await create.boundingBox())!.width).toBeLessThanOrEqual(264)
    await page.mouse.move(800, 600)
    await expect(tip).toHaveCount(0)
    await create.hover({ force: true })
    await expect(tip).toHaveText(`New project in ${teamName}`)
    await page.screenshot({ path: test.info().outputPath('sidebar-offline.png') })
    await context.setOffline(false)
    await connectionIs(page, 'Connected')

    // The phone drawer has no room for a tooltip beside it: the row shows the whole name.
    await page.setViewportSize({ width: 375, height: 812 })
    await page.getByRole('button', { name: 'Menu', exact: true }).click()
    const drawer = page.locator('.app-shell__drawer')
    await expect(link).toBeInViewport({ ratio: 1 })
    await expectNoOverlap(drawer)
    expect((await link.boundingBox())!.height).toBeGreaterThan(32)
    await page.screenshot({ path: test.info().outputPath('drawer.png') })
})
