import { connectionIs, expect, fields, newAccount, projectOf, serverCreate, serverTicket, signedInAs, test } from './support/app'

// Team settings' Board columns: one list for every board of the team, with the statuses of
// each column in order, and the board grouping its cards by that order.
test('columns edited in team settings reach every board, group its cards, and hold a drag to its status', async ({ page, context, baseURL }) => {
    const account = await newAccount('columns')
    const world = await projectOf(account)
    const [todo, doing, done] = world.statusIds
    const [todoName, doingName, doneName] = world.statusNames
    const a = await serverCreate(account, world.projectId, fields('Doing one', { status_id: doing }))
    await serverCreate(account, world.projectId, fields('Done one', { status_id: done }))
    await serverCreate(account, world.projectId, fields('Done two', { status_id: done }))
    const waiting = await serverCreate(account, world.projectId, fields('Waiting', { status_id: todo }))
    await signedInAs(context, account, baseURL!)

    await page.goto(`/teams/${world.teamId}/settings`)
    await connectionIs(page, 'Connected')
    const section = page.getByRole('region', { name: 'Board columns and statuses' })
    const card = (name: string) => section.getByRole('button', { name: `Edit status ${name}` })
    const menu = async (column: string, item: string) => {
        await section.getByRole('button', { name: `Actions for column ${column}` }).click()
        await page.getByRole('menuitem', { name: item }).click()
    }

    // Done goes into the middle column, above the status that was there, by dragging.
    await card(doneName).dragTo(card(doingName))
    await expect(section.getByRole('list', { name: `Statuses in ${doingName}` }).getByRole('button')).toHaveText([new RegExp(`^${doneName}`), new RegExp(`^${doingName}`)])
    await expect(section.getByText('Saved.')).toBeVisible()
    await menu(doneName, 'Delete')
    await menu(doingName, 'Rename…')
    await page.getByRole('dialog').getByLabel('Column name').fill('Under way')
    await page.getByRole('dialog').getByRole('button', { name: 'Rename' }).click()
    await expect(section.getByRole('heading', { name: 'Under way' })).toBeVisible()
    await expect(section.getByText('Saved.')).toBeVisible()

    // Every board of the team, the second project's too.
    const { data: projects } = await account.api.POST('/api/v1/projects/list', { body: {} })
    const mine = projects!.items!.filter((project) => project.team_id === world.teamId)
    expect(mine.length).toBe(2)
    const saved = async () => (await account.api.GET('/api/v1/teams/{id}/board-columns', { params: { path: { id: world.teamId } } })).data!.columns.map((column) => column.name)
    await expect.poll(saved).toEqual([todoName, 'Under way'])
    let boardId = ''
    for (const project of mine) {
        const { data } = await account.api.POST('/api/v1/boards/list', { body: { project_id: project.id } })
        const board = data!.items![0]
        if (project.id === world.projectId) boardId = board.id
        expect(board.columns!.map((column) => [column.name, column.status_ids])).toEqual([
            [todoName, [todo]],
            ['Under way', [done, doing]],
        ])
    }

    const cards = () => page.getByRole('region', { name: 'Under way', exact: true }).getByRole('listitem').getByRole('link').allTextContents()
    await page.goto(`/boards/${boardId}`)
    await expect.poll(cards).toEqual(['Done one', 'Done two', 'Doing one'])

    // Dropped at the very bottom, a card from elsewhere joins the first status's group.
    const last = page.getByRole('listitem', { name: 'Doing one' })
    const box = (await last.boundingBox())!
    await page.getByRole('listitem', { name: 'Waiting' }).dragTo(last, { targetPosition: { x: box.width / 2, y: box.height - 2 } })
    await expect.poll(cards).toEqual(['Done one', 'Done two', 'Waiting', 'Doing one'])
    await expect.poll(async () => (await serverTicket(account, waiting.id))?.status_id).toBe(done)
    expect((await serverTicket(account, a.id))?.status_id).toBe(doing)
    await page.reload()
    await expect.poll(cards).toEqual(['Done one', 'Done two', 'Waiting', 'Doing one'])
})
