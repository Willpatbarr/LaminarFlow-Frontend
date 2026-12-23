import { connectionIs, expect, fields, newAccount, openProject, projectOf, serverCreate, signedInAs, test, unique } from './support/app'

// LAM-199: a second team, and a project in it, made from the sidebar after first run. Both
// must be on the server (not only on the screen) and survive a reload.

test('a second team and a project in it are made from the sidebar and survive a reload', async ({ page, context, baseURL }) => {
    const account = await newAccount('newteam')
    const world = await projectOf(account)
    await signedInAs(context, account, baseURL!)
    await openProject(page, world)
    await connectionIs(page, 'Connected')

    const teamName = unique('Growth')
    const projectName = unique('Runtime')
    const rail = page.locator('.side-nav')

    // The team: an empty name is not allowed, Enter creates, and the app opens the new team.
    await rail.getByRole('button', { name: 'New team' }).click()
    const teamDialog = page.getByRole('dialog', { name: 'New team' })
    await expect(teamDialog.getByRole('button', { name: 'Create team' })).toBeDisabled()
    await teamDialog.getByLabel('Name').fill(teamName)
    await teamDialog.getByLabel('Name').press('Enter')
    await expect(teamDialog).toBeHidden()
    await expect(page).toHaveURL(/\/teams\/[^/]+$/)
    const teamUrl = page.url()
    await expect(rail.getByRole('combobox', { name: 'Team' })).toContainText(teamName)

    // The project goes into the team in view, and the button says which.
    await rail.getByRole('button', { name: `New project in ${teamName}` }).click()
    const projectDialog = page.getByRole('dialog', { name: `New project in ${teamName}` })
    await projectDialog.getByLabel('Name').fill(projectName)
    await projectDialog.getByRole('button', { name: 'Create project' }).click()
    await expect(projectDialog).toBeHidden()
    await expect(page).toHaveURL(/\/projects\/[^/]+$/)
    await expect(rail.getByRole('link', { name: projectName })).toBeVisible()

    // On the server, in the right team. Read by id: a list is paged and the workspace is shared.
    const teamId = /\/teams\/([^/]+)$/.exec(teamUrl)![1]
    const projectId = /\/projects\/([^/]+)$/.exec(page.url())![1]
    const team = (await account.api.GET('/api/v1/teams/{id}', { params: { path: { id: teamId } } })).data!
    expect(team.name).toBe(teamName)
    expect(team.statuses).toHaveLength(3)
    const project = (await account.api.GET('/api/v1/projects/{id}', { params: { path: { id: projectId } } })).data!
    expect(project).toMatchObject({ name: projectName, team_id: teamId })

    // A name already taken is shown on the field and the dialog stays.
    await rail.getByRole('button', { name: 'New team' }).click()
    await teamDialog.getByLabel('Name').fill(teamName)
    await teamDialog.getByLabel('Name').press('Enter')
    await expect(teamDialog.getByText(/already exists/)).toBeVisible()
    await teamDialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(teamDialog).toBeHidden()

    // Survives a reload.
    await page.reload()
    await expect(rail.getByRole('combobox', { name: 'Team' })).toContainText(teamName)
    await expect(rail.getByRole('link', { name: projectName })).toBeVisible()
})

test('the actions are there in the collapsed rail, and in the phone drawer', async ({ page, context, baseURL }) => {
    const account = await newAccount('newteamrail')
    const world = await projectOf(account)
    await signedInAs(context, account, baseURL!)
    await openProject(page, world)

    await page.getByRole('button', { name: 'Collapse sidebar' }).click()
    const rail = page.locator('.side-nav--collapsed')
    await expect(rail.getByRole('button', { name: 'New team' })).toBeVisible()
    await expect(rail.getByRole('button', { name: /^New project in / })).toBeVisible()
    await rail.getByRole('button', { name: 'New team' }).click()
    await expect(page.getByRole('dialog', { name: 'New team' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)

    await page.setViewportSize({ width: 375, height: 812 })
    await page.getByRole('button', { name: 'Menu', exact: true }).click()
    const drawer = page.locator('.app-shell__drawer')
    await expect(drawer.getByRole('button', { name: 'New team' })).toBeVisible()
    await expect(drawer.getByRole('button', { name: /^New project in / })).toBeVisible()
})

// LFW-2: a project's ticket id letters are chosen when it is made and changed in the team's
// settings, and the project is deleted from there: its tickets go, its documents stay.
test("a project's letters are chosen and changed, and the project is deleted with its documents kept", async ({ page, context, baseURL }) => {
    const account = await newAccount('projectkey')
    const world = await projectOf(account)
    await signedInAs(context, account, baseURL!)
    await openProject(page, world)
    await connectionIs(page, 'Connected')

    // Keys are unique in the shared workspace: random ones, so a rerun does not collide.
    const letters = () => Array.from({ length: 5 }, () => String.fromCharCode(65 + Math.floor(Math.random() * 26))).join('')
    const first = letters()
    const second = letters()
    const projectName = unique('Keyed')
    const rail = page.locator('.side-nav')

    await rail.getByRole('button', { name: /^New project in / }).click()
    const projectDialog = page.getByRole('dialog', { name: /^New project in / })
    await projectDialog.getByLabel('Name').fill(projectName)
    await projectDialog.getByLabel('Ticket ID letters').fill(first.toLowerCase())
    await expect(projectDialog.getByLabel('Ticket ID letters')).toHaveValue(first)
    await projectDialog.getByRole('button', { name: 'Create project' }).click()
    await expect(projectDialog).toBeHidden()
    await expect(page).toHaveURL(/\/projects\/[^/]+$/)
    const projectId = /\/projects\/([^/]+)$/.exec(page.url())![1]
    const read = () => account.api.GET('/api/v1/projects/{id}', { params: { path: { id: projectId } } })
    expect((await read()).data!.key).toBe(first)

    // Change the letters in the team's settings.
    await page.goto(`/teams/${world.teamId}/settings`)
    const section = page.getByRole('region', { name: 'Projects' })
    await expect(section.getByText(first, { exact: true })).toBeVisible()
    await section.getByRole('button', { name: `Edit ${projectName}` }).click()
    const editDialog = page.getByRole('dialog', { name: 'Edit project' })
    await editDialog.getByLabel('Ticket ID letters').fill(second)
    await editDialog.getByRole('button', { name: 'Save' }).click()
    await expect(editDialog).toBeHidden()
    await expect(section.getByText(second, { exact: true })).toBeVisible()
    expect((await read()).data!.key).toBe(second)

    // A ticket and a document in it, made elsewhere; then delete it.
    await serverCreate(account, projectId, fields('Goes with the project'))
    const made = await account.api.POST('/api/v1/documents', {
        params: { header: { 'Idempotency-Key': crypto.randomUUID() } },
        body: { title: 'Stays', type: 'normal', project_id: projectId, body: { content: 'Kept.' } },
    })
    const documentId = made.data!.id
    await section.getByRole('button', { name: `Delete ${projectName}` }).click()
    const deleteDialog = page.getByRole('dialog', { name: `Delete “${projectName}”` })
    await expect(deleteDialog.getByText(/^1 ticket is deleted for good/)).toBeVisible()
    await expect(deleteDialog.getByText(/^Its document is kept, in /)).toBeVisible()
    const confirm = deleteDialog.getByRole('button', { name: 'Delete project' })
    await expect(confirm).toBeDisabled()
    await deleteDialog.getByLabel(`Type ${projectName} to delete it`).fill(projectName)
    await confirm.click()
    await expect(deleteDialog).toBeHidden()
    await expect(section.getByText(projectName, { exact: true })).toHaveCount(0)

    expect((await read()).response.status).toBe(404)
    const kept = (await account.api.GET('/api/v1/documents/{id}', { params: { path: { id: documentId } } })).data!
    expect(kept).toMatchObject({ project_id: null, team_id: world.teamId })
})
