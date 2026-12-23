import { connectionIs, expect, fields, newAccount, openTicket, pickProperty, projectOf, serverCreate, signedInAs, test } from './support/app'

// LAM-114: the history under the comments on the ticket page. A status change
// made on the page puts a line at the top, worded plainly and with names.

test('changing a status adds a line to the ticket\'s activity', async ({ page, context, baseURL }) => {
    const account = await newAccount('alice')
    const world = await projectOf(account)
    const ticket = await serverCreate(account, world.projectId, fields('Track my changes'))

    await signedInAs(context, account, baseURL!)
    await openTicket(page, ticket.id, 'Track my changes')
    await connectionIs(page, 'Connected')

    const activity = page.getByRole('region', { name: 'Activity' })
    await expect(activity.getByText(/created this ticket/)).toBeVisible()

    await pickProperty(page, 'Status', world.statusNames[1])
    // The first status a ticket gets has no "from"; either wording names the new status.
    await expect(activity.getByText(new RegExp(`You (moved this from .+ to|set the status to) ${world.statusNames[1]}`))).toBeVisible()
    // Newest first.
    await expect(activity.getByRole('listitem').first()).toContainText(world.statusNames[1])
})

// LFW-109: an agent working with the person's own API token writes as that person,
// and the page says which token: "You (via token ...)" on the history and the comment.
test('a change and a comment made with my own token name the token', async ({ page, context, baseURL }) => {
    const account = await newAccount('alice')
    const world = await projectOf(account)
    const ticket = await serverCreate(account, world.projectId, fields('Before the agent'))
    const made = await account.api.POST('/api/v1/auth/tokens', { body: { label: 'e2e agent', scopes: ['ticket:read', 'ticket:write'] } })
    const bearer = { 'Content-Type': 'application/json', Authorization: `Bearer ${made.data!.token}` }
    const renamed = await fetch(`${baseURL}/api/v1/tickets/${ticket.id}`, {
        method: 'PUT',
        headers: { ...bearer, 'If-Match': `"${ticket.version}"` },
        body: JSON.stringify({ ...fields('After the agent') }),
    })
    expect(renamed.status).toBe(200)
    const commented = await fetch(`${baseURL}/api/v1/comments`, {
        method: 'POST',
        headers: bearer,
        body: JSON.stringify({ ticket_id: ticket.id, body: 'Left by the agent' }),
    })
    expect(commented.status).toBe(200)

    await signedInAs(context, account, baseURL!)
    await openTicket(page, ticket.id, 'After the agent')

    const activity = page.getByRole('region', { name: 'Activity' })
    await expect(activity.getByText('You (via token e2e agent) changed the title from "Before the agent" to "After the agent"')).toBeVisible()
    // Made by hand (through the session): no token named.
    await expect(activity.getByText('You created this ticket')).toBeVisible()
    const comments = page.getByRole('region', { name: /Comments/ })
    await expect(comments.getByText('You (via token e2e agent)')).toBeVisible()
})
