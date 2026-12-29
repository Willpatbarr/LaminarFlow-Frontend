import {
    connectionIs,
    expect,
    fields,
    newAccount,
    projectOf,
    serverCreate,
    serverTicket,
    signedInAs,
    test,
} from './support/app'

// LAM-95: the team's statuses, edited from team settings. Every assertion about
// "saved" reads the server, not the screen.
test('statuses edited as cards in their columns reach the server, and survive a reload', async ({
    page,
    context,
    baseURL,
}) => {
    const account = await newAccount('statuses')
    const world = await projectOf(account)
    const [todo, doing, done] = world.statusIds
    const [todoName, doingName, doneName] = world.statusNames
    const stuck = await serverCreate(account, world.projectId, fields('Stuck in progress', { status_id: doing }))
    await signedInAs(context, account, baseURL!)

    const serverStatuses = async () => {
        const { data } = await account.api.GET('/api/v1/teams/{id}', { params: { path: { id: world.teamId } } })
        return [...(data?.statuses ?? [])].sort((a, b) => a.position - b.position)
    }
    const section = page.getByRole('region', { name: 'Board columns and statuses' })
    const cardsIn = (column: string) => async () =>
        (await section.getByRole('list', { name: `Statuses in ${column}` }).getByRole('button').evaluateAll((cards) => cards.map((card) => card.getAttribute('aria-label')!))).map((name) =>
            name.replace('Edit status ', ''),
        )
    const card = (name: string) => section.getByRole('button', { name: `Edit status ${name}` })

    // Reachable from the ticket list's header.
    await page.goto(`/projects/${world.projectId}`)
    await page.getByRole('link', { name: 'Edit statuses' }).click()
    await expect(page.getByRole('heading', { name: 'Team settings' })).toBeVisible()
    await connectionIs(page, 'Connected')
    await expect.poll(cardsIn(todoName)).toEqual([todoName])

    // Rename and recolour (LAM-192). The column that had its name follows it.
    await card(todoName).click()
    const edit = page.getByRole('dialog')
    await edit.getByLabel('Status name').fill('Backlog')
    await edit.getByLabel('Colour').selectOption({ label: 'Violet' })
    await edit.getByRole('button', { name: 'Save' }).click()
    await expect.poll(async () => (await serverStatuses()).map((s) => [s.name, s.id === todo ? s.color : ''])).toEqual([['Backlog', 'violet'], [doingName, ''], [doneName, '']])
    await expect(section.getByRole('heading', { name: 'Backlog' })).toBeVisible()

    // To the top of another column, from the keyboard's way in. The team's order follows.
    await card(doneName).press('Enter')
    await edit.getByLabel('Column', { exact: true }).selectOption({ label: 'Backlog' })
    await edit.getByLabel('Place in the column').selectOption({ label: 'First' })
    await edit.getByRole('button', { name: 'Save' }).click()
    await expect.poll(cardsIn('Backlog')).toEqual([doneName, 'Backlog'])
    await expect.poll(async () => (await serverStatuses()).map((s) => s.id)).toEqual([done, todo, doing])

    // Delete a status that a ticket uses: the dialog asks where it goes.
    await card(doingName).click()
    await edit.getByRole('button', { name: 'Delete status' }).click()
    const dialog = page.getByRole('dialog', { name: new RegExp(`Delete .${doingName}.`) })
    await expect(dialog).toContainText('1 ticket uses this status')
    await dialog.getByLabel('Move tickets to').selectOption({ label: doneName })
    await dialog.getByRole('button', { name: 'Delete status' }).click()
    await expect.poll(cardsIn(doingName)).toEqual([])
    await expect.poll(async () => (await serverStatuses()).map((s) => s.id)).toEqual([done, todo])
    await expect.poll(async () => (await serverTicket(account, stuck.id))?.status_id).toBe(done)

    // Add one: it goes in the first column, whatever its type.
    await section.getByRole('button', { name: 'Add status' }).click()
    await edit.getByLabel('Status name').fill('Review')
    await edit.getByLabel('Type').selectOption({ label: 'In progress' })
    await edit.getByRole('button', { name: 'Add status' }).click()
    await expect.poll(cardsIn('Backlog')).toEqual([doneName, 'Backlog', 'Review'])

    // And one in a column that was picked.
    await section.getByRole('button', { name: 'Add status' }).click()
    await edit.getByLabel('Status name').fill('Testing')
    await edit.getByLabel('Column', { exact: true }).selectOption({ label: doingName })
    await edit.getByRole('button', { name: 'Add status' }).click()
    await expect.poll(cardsIn(doingName)).toEqual(['Testing'])
    await expect.poll(async () => (await serverStatuses()).map((s) => s.name)).toEqual([doneName, 'Backlog', 'Review', 'Testing'])

    await page.reload()
    await expect.poll(cardsIn('Backlog')).toEqual([doneName, 'Backlog', 'Review'])
    await expect.poll(cardsIn(doingName)).toEqual(['Testing'])
})
