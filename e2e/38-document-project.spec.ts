import { expect, newAccount, pickProject, projectOf, signedInAs, test } from './support/app'

// LAM-138: a new document made while the list is filtered to a project is in that
// project and shows in its Documents tab; the Project picker on the document page
// makes it team-wide, and the list then labels it as such.

const UUID = /\/documents\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

test('New document from a filtered list lands in that project; the picker makes it team-wide', async ({
    page,
    context,
    baseURL,
}) => {
    const account = await newAccount('doc-project')
    const world = await projectOf(account)
    await signedInAs(context, account, baseURL!)

    await page.goto('/documents')
    await pickProject(page, 'Project', world.projectName)
    await page.getByRole('button', { name: 'New document' }).click()
    await expect(page).toHaveURL(UUID)
    const id = page.url().split('/').pop()!
    await expect(page.getByLabel('Project', { exact: true })).toContainText(world.projectName)

    await page.getByLabel('Document title').fill('Filed here')
    await page.getByLabel('Document title').blur()
    await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible()

    const tab = page.getByRole('list', { name: 'Documents' })
    await page.goto(`/projects/${world.projectId}/documents`)
    await expect(tab.getByRole('link', { name: 'Filed here' })).toBeVisible()

    // Team-wide, explicitly, from the document page.
    await tab.getByRole('link', { name: 'Filed here' }).click()
    await pickProject(page, 'Project', 'Team-wide (no project)')
    await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible()
    await expect.poll(async () => (await account.api.GET('/api/v1/documents/{id}', { params: { path: { id } } })).data?.project_id).toBeNull()

    // The whole team's documents: opening the project above made it the pick (LFW-3), so
    // a bare /documents would start on that project.
    await page.goto(`/documents?team=${world.teamId}`)
    const row = page.getByRole('list', { name: 'Documents' }).getByRole('listitem').filter({ hasText: 'Filed here' })
    await expect(row.getByText('Team-wide')).toBeVisible()
    await page.goto(`/projects/${world.projectId}/documents`)
    await expect(page.getByRole('link', { name: 'Filed here' })).toHaveCount(0)
})

// LAM-170: the filter is in the address, so the palette's New document files it in the filtered project too.
test('Ctrl+K New document on a filtered /documents lands in that project, and survives a reload', async ({
    page,
    context,
    baseURL,
}) => {
    const account = await newAccount('doc-project-palette')
    const world = await projectOf(account)
    await signedInAs(context, account, baseURL!)

    await page.goto('/documents')
    await pickProject(page, 'Project', world.projectName)
    await page.reload()
    await expect(page.getByLabel('Project', { exact: true })).toContainText(world.projectName)

    await page.keyboard.press('Control+k')
    await page.keyboard.type('new doc')
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(UUID)
    const id = page.url().split('/').pop()!
    await expect(page.getByLabel('Project', { exact: true })).toContainText(world.projectName)
    await expect
        .poll(async () => (await account.api.GET('/api/v1/documents/{id}', { params: { path: { id } } })).data?.project_id)
        .toBe(world.projectId)
})
