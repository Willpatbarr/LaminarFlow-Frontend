import { connectionIs, expect, newAccount, projectOf, signedInAs, test } from './support/app'

// Team settings' GitHub rules, against the real server: suggestions, a save, a deleted status.
test('GitHub rules are edited in team settings, survive a reload, and say when a status is gone', async ({ page, context, baseURL }) => {
    const account = await newAccount('github-rules')
    const world = await projectOf(account)
    const [todo, doing, done] = world.statusIds
    const [todoName, , doneName] = world.statusNames
    await signedInAs(context, account, baseURL!)

    const server = async () => (await account.api.GET('/api/v1/teams/{id}/github-rules', { params: { path: { id: world.teamId } } })).data!
    const suggested = await server()
    expect(suggested.version).toBe(0)

    await page.goto(`/teams/${world.teamId}/settings`)
    await connectionIs(page, 'Connected')
    const section = page.getByRole('region', { name: 'GitHub', exact: true })
    const rules = section.getByRole('list', { name: 'GitHub rules' }).getByRole('listitem')
    await expect(rules).toHaveCount(suggested.rules.length)
    await expect(section.getByText('Nothing yet.')).toBeVisible()

    await section.getByRole('button', { name: 'Add rule' }).click()
    const added = rules.last()
    await added.getByLabel('When').selectOption({ label: 'CI fails' })
    await added.getByLabel('Move the ticket from').selectOption({ label: 'Only statuses I choose' })
    await added.getByRole('checkbox', { name: doneName }).check()
    await added.getByLabel('To', { exact: true }).selectOption({ label: todoName })
    await added.getByText('More conditions').click()
    await added.getByLabel('Only in this repository').fill('me/app')
    await section.getByRole('radio', { name: 'Live' }).click()
    await section.getByRole('button', { name: 'Save GitHub rules' }).click()
    await expect(section.getByText('GitHub rules saved.')).toBeVisible()

    const saved = await server()
    expect(saved.mode).toBe('live')
    expect(saved.rules.at(-1)).toMatchObject({ trigger: 'ci_failed', from: 'listed', from_status_ids: [done], to_status_id: todo, repo: 'me/app' })

    await page.reload()
    await expect(section.getByRole('radio', { name: 'Live' })).toBeChecked()
    await expect(rules.last().getByLabel('To', { exact: true })).toHaveValue(todo)
    // Open already, because this rule has one.
    await expect(rules.last().getByLabel('Only in this repository')).toHaveValue('me/app')
    await expect(rules.last().getByLabel('Only in this repository')).toBeVisible()
    await expect(rules.first().getByLabel('Only in this repository')).toBeHidden()

    // The status it moves to goes: the rule stays, and asks for another.
    await account.api.DELETE('/api/v1/teams/{id}/statuses/{status_id}', {
        params: { path: { id: world.teamId, status_id: todo }, query: { move_to: doing } },
    } as never)
    await expect(rules.last().getByLabel('To', { exact: true })).toHaveValue('')
    await expect(rules.last().getByText('Does nothing yet: choose the status')).toBeVisible()
})
