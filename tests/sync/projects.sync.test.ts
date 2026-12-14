import { afterEach, describe, expect, it } from 'vitest'

import { eventually, startClient, type Rig } from './support/rig'
import { fields, must, newAccount, newWorld, serverCreate } from './support/stack'

// A project deleted elsewhere (LFS-86), for real: the server deletes its tickets, comments, epics,
// boards and saved views with it, moves its documents to the team, and says only `project.deleted`.
// The engine drops the same rows and the edits it had queued for them, and sends none of those.

let rigs: Rig[] = []
afterEach(async () => {
  await Promise.all(rigs.map((rig) => rig.stop()))
  rigs = []
})

describe('project.deleted', () => {
  it('drops the project with everything the server deleted, moves its documents to the team, and sends nothing queued for them', async () => {
    const me = await newAccount('me')
    const world = await newWorld(me)
    const kept = await newWorld(me)
    const gone = await serverCreate(me, world.projectId, fields('Goes with the project', { status_id: world.statusIds[0] }))
    const held = await serverCreate(me, world.projectId, fields('Held on the wire', { status_id: world.statusIds[0] }))
    const other = await serverCreate(me, kept.projectId, fields('In another project', { status_id: kept.statusIds[0] }))
    must('comment', await me.api.POST('/api/v1/comments', { body: { ticket_id: gone.id, body: 'On a doomed ticket' } }))
    const doc = must(
      'document',
      await me.api.POST('/api/v1/documents', { body: { title: 'Survives', type: 'normal', project_id: world.projectId, body: { content: 'x' } } }),
    )

    const rig = await startClient(me)
    rigs.push(rig)
    await eventually('the socket is live', () => rig.connection() === 'live' || undefined)
    await rig.engine.create('epic', { project_id: world.projectId, name: 'Doomed epic', description: '' })
    await rig.engine.create('saved_view', {
      team_id: world.teamId,
      project_id: world.projectId,
      board_id: null,
      layout: 'list',
      name: 'Doomed view',
      is_shared: false,
      config: {},
    })
    await rig.engine.idle()
    const before = await rig.db.snapshot()
    expect(before.epics.some((e) => e.project_id === world.projectId)).toBe(true)
    expect(before.savedViews.some((v) => v.project_id === world.projectId)).toBe(true)
    expect(before.boards.some((b) => b.project_id === world.projectId)).toBe(true)
    expect(before.comments.some((c) => c.ticket_id === gone.id)).toBe(true)

    // One edit on the wire and one queued behind it when the project goes.
    const hold = rig.hold((r) => r.method === 'PUT' && r.path.endsWith(held.id))
    await rig.engine.updateTicket(held.id, { title: 'Edited on the wire' })
    await hold.reached
    await rig.engine.updateTicket(gone.id, { title: 'Queued behind it' })
    expect((await rig.db.snapshot()).outbox).toHaveLength(2)

    const deleted = await me.api.DELETE('/api/v1/projects/{id}', { params: { path: { id: world.projectId } } })
    expect(deleted.response.status).toBe(204)
    // The feed waits while a request is on the wire, so the frame is applied once the held edit is
    // answered, and before anything queued behind it is picked.
    const frame = await eventually('project.deleted arrives', () => rig.frames.find((f) => f.frame.type === 'project.deleted'))
    hold.release()
    expect(await frame.changed).toBe(true)
    await rig.engine.idle()

    const after = await rig.db.snapshot()
    expect(after.outbox).toEqual([])
    expect(after.tickets.filter((t) => t.project_id === world.projectId)).toEqual([])
    expect(after.tickets.some((t) => t.id === other.id)).toBe(true)
    expect(after.comments.filter((c) => c.ticket_id === gone.id)).toEqual([])
    expect(after.epics.filter((e) => e.project_id === world.projectId)).toEqual([])
    expect(after.boards.filter((b) => b.project_id === world.projectId)).toEqual([])
    expect(after.savedViews.filter((v) => v.project_id === world.projectId)).toEqual([])
    expect(after.projects.some((p) => p.id === kept.projectId)).toBe(true)
    expect(after.documents.find((d) => d.id === doc.id)).toMatchObject({ team_id: world.teamId, project_id: null, folder_id: null })
    // The queued edit was never sent; the held one was already on the wire.
    expect(rig.requests.filter((r) => r.method === 'PUT' && r.path.endsWith(gone.id))).toEqual([])

    // A fresh list agrees with what the frame left.
    await rig.engine.hydrate()
    const listed = await rig.db.snapshot()
    expect(listed.savedViews.filter((v) => v.project_id === world.projectId)).toEqual([])
    expect(listed.tickets.filter((t) => t.project_id === world.projectId)).toEqual([])
    expect(listed.documents.find((d) => d.id === doc.id)).toMatchObject({ team_id: world.teamId, project_id: null })
  })
})
