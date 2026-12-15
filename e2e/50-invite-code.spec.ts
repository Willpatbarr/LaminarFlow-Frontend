import { connectionIs, expect, fields, newAccount, serverCreate, serverUpdate, signedInAs, test, unique } from './support/app'

// Teams by invite code (ADR 0009). A new account is in no team. A makes one and copies its
// code; B, new, sees the no-team screen, enters the code and sees A's ticket with its id, then
// A's next change live. C, with no code, sees none of it - not even through a deep link.

test('a code given by a team owner lets a new account in, and nobody else', async ({ page, context, browser, baseURL }) => {
    const alice = await newAccount('owner')
    const bob = await newAccount('joiner')
    const carol = await newAccount('outsider')
    const teamName = unique('Invited')
    const projectName = unique('Shared')

    // A: no team yet, so the no-team screen; "Create a team" makes the team and its first project.
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await signedInAs(context, alice, baseURL!)
    await page.goto('/')
    await expect(page.getByRole('heading', { name: 'Join a team', level: 1 })).toBeVisible()
    await page.getByRole('button', { name: 'Create a team' }).click()
    await page.getByLabel('Team name').fill(teamName)
    await page.getByLabel('Project name').fill(projectName)
    await page.getByRole('button', { name: 'Create team and project' }).click()
    await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible()
    await page.goto('/tickets')
    await expect(page.getByText(`No tickets in ${projectName} yet`)).toBeVisible()

    const teams = (await alice.api.POST('/api/v1/teams/list', { body: { limit: 50 } })).data!.items!
    const team = teams.find((t) => t.name === teamName)!
    expect(team.my_role).toBe('owner')
    const project = (await alice.api.POST('/api/v1/projects/list', { body: { limit: 50 } })).data!.items!.find((p) => p.name === projectName)!
    const ticket = await serverCreate(alice, project.id, fields('Shared by the owner'))
    const id = `${project.key}-${ticket.number}`

    // A copies the code from team settings.
    await page.goto(`/teams/${team.id}/settings`)
    const section = page.getByRole('region', { name: 'Invite code' })
    const shown = (await section.locator('[data-invite-code]').textContent())!.trim()
    expect(shown).toMatch(/^[2-9A-HJKMNP-Z]{5}-[2-9A-HJKMNP-Z]{5}$/)
    await section.getByRole('button', { name: 'Copy code' }).click()
    await expect(section.getByText('Invite code copied to clipboard.')).toBeVisible()
    const copied = await page.evaluate(() => navigator.clipboard.readText())
    expect(copied).toBe(shown)

    // B: the no-team screen, then the code as someone might type it.
    const bobContext = await browser.newContext()
    await signedInAs(bobContext, bob, baseURL!)
    const bobPage = await bobContext.newPage()
    await bobPage.goto(`/tickets/${ticket.id}`)
    await expect(bobPage.getByRole('heading', { name: 'Join a team', level: 1 })).toBeVisible()
    await bobPage.getByLabel('Invite code').fill(` ${copied.toLowerCase().replace('-', ' ')} `)
    await bobPage.getByRole('button', { name: 'Join team' }).click()
    await expect(bobPage.getByText(`Joined ${teamName}`)).toBeVisible()
    const row = bobPage.getByRole('link', { name: 'Shared by the owner' })
    await expect(row).toBeVisible()
    await expect(bobPage.locator('li', { has: row }).locator('[data-ticket-id]')).toHaveAttribute('data-ticket-id', id)
    await expect(row).toHaveAccessibleDescription(new RegExp(id))
    await connectionIs(bobPage, 'Connected')

    // A's next change reaches B with no reload.
    await serverUpdate(alice, ticket.id, ticket.version, fields('Renamed by the owner'))
    await expect(bobPage.getByRole('link', { name: 'Renamed by the owner' })).toBeVisible()
    // B is a member: no code for B on team settings.
    await bobPage.goto(`/teams/${team.id}/settings`)
    await expect(bobPage.getByRole('heading', { name: 'Team settings' })).toBeVisible()
    await expect(bobPage.getByRole('region', { name: 'Invite code' })).toHaveCount(0)

    // C: no code, nothing to see, a deep link included; the server agrees.
    const carolContext = await browser.newContext()
    await signedInAs(carolContext, carol, baseURL!)
    const carolPage = await carolContext.newPage()
    await carolPage.goto(`/tickets/${ticket.id}`)
    await expect(carolPage.getByRole('heading', { name: 'Join a team', level: 1 })).toBeVisible()
    await expect(carolPage.getByText('Renamed by the owner')).toHaveCount(0)
    expect((await carol.api.GET('/api/v1/tickets/{id}', { params: { path: { id: ticket.id } } })).response.status).toBe(404)
    expect((await carol.api.GET('/api/v1/teams/{id}/invite-code', { params: { path: { id: team.id } } })).response.status).toBe(404)

    await bobContext.close()
    await carolContext.close()
})
