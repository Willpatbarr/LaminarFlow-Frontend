import { describe, expect, it } from 'vitest'

import { DashboardBoard, DashboardFailure, storageKey, type BoardStorage, type BoardTimer, type DashboardServer, type ServerDashboard } from './board'
import { apply, cloneBoxes } from './change'
import type { Box, Change } from './layout'

// The board's own rules, then its half of the conversation with the server: the Swift
// app's DashboardTests ("Saving") and DashboardSyncTests, case for case.

const P = '00000000-0000-4000-8000-00000000000a'
const Q = '00000000-0000-4000-8000-00000000000b'
const STATUS = '00000000-0000-4000-8000-0000000000aa'

function memory(): BoardStorage & { data: Map<string, string> } {
    const data = new Map<string, string>()
    return {
        data,
        getItem: (key) => data.get(key) ?? null,
        setItem: (key, value) => void data.set(key, value),
        removeItem: (key) => void data.delete(key),
    }
}

/** A timer that never fires on its own: retries happen when a test calls send(). */
const manual: BoardTimer = { set: () => 0, clear: () => {} }

const project = (id: string, pieces: Box['pieces'] = []): Box => ({ project_id: id, hue: 'teal', symbol: 'folder.fill', pieces })

/** The server's half, with the app's own rules: what `POST /dashboard/changes` does. */
class FakeServer {
    held: ServerDashboard = { version: 0, projects: [] }
    failure: DashboardFailure['kind'] | null = null
    /** Makes the change, then loses the answer. */
    losesAnswer = false
    requests: Change[][] = []
    /** A project whose changes it will not take. */
    refuses: string | null = null

    make(change: Change) {
        const next = cloneBoxes(this.held.projects)
        if (!apply(change, next)) return
        this.held = { version: this.held.version + 1, projects: next }
    }

    get server(): DashboardServer {
        return {
            get: async () => {
                if (this.failure) throw new DashboardFailure(this.failure)
                return structuredClone(this.held)
            },
            change: async (changes) => {
                if (this.failure) throw new DashboardFailure(this.failure)
                this.requests.push(changes)
                if (this.refuses && changes.some((change) => change.project_id === this.refuses)) throw new DashboardFailure('refused')
                for (const change of changes) this.make(change)
                if (this.losesAnswer) throw new DashboardFailure('later')
                return structuredClone(this.held)
            },
        }
    }
}

const newBoard = (storage: BoardStorage, account = 'a') => new DashboardBoard(account, storage, manual)

/** A board joined to the fake server. */
async function joined(fake: FakeServer, storage: BoardStorage) {
    const board = newBoard(storage)
    board.server = fake.server
    board.join(structuredClone(fake.held))
    board.send()
    await board.sent()
    return board
}

const ids = (board: DashboardBoard) => board.projects.map((box) => box.project_id)

describe('the board on this device', () => {
    it('takes no more than a box holds', () => {
        const board = newBoard(memory())
        board.add(project('p', [{ id: 'l', kind: 'list' }, { id: 'g', kind: 'progress' }, { id: 'c', kind: 'count' }]))
        expect(board.addPiece({ kind: 'milestone' }, 'p')).toBeNull()
        expect(board.addPiece({ kind: 'pin', pin: { type: 'ticket', id: 't' } }, 'p')).not.toBeNull()
        expect(board.addPiece({ kind: 'count' }, 'p')).toBeNull()
        expect(board.projects[0].pieces).toHaveLength(4)
    })

    it('is kept per account', () => {
        const storage = memory()
        const board = newBoard(storage)
        expect(board.projects).toEqual([])
        board.add(project('p', [{ id: 'c1', kind: 'count' }, { id: 'c2', kind: 'count', status_id: 'done' }]))
        board.addPiece({ kind: 'pin', pin: { type: 'link', url: 'https://example.com', title: 'Site' } }, 'p')
        board.add(project('q'))
        board.setLook('q', { hue: 'clay', symbol: 'leaf.fill' })
        board.swapProjects('p', 'q')

        const again = newBoard(storage)
        expect(again.projects).toEqual(board.projects)
        expect(ids(again)).toEqual(['q', 'p'])
        expect(newBoard(storage, 'b').projects).toEqual([])
    })

    it('starts empty, and remembers taking everything off', () => {
        const storage = memory()
        const board = newBoard(storage)
        board.add(project('p'))
        const removed = board.projects[0]
        board.removeProject('p')
        expect(newBoard(storage).projects).toEqual([])
        board.restore(removed, 0)
        expect(board.projects).toEqual([removed])
    })

    it('keeps what it does not know, and an unreadable copy aside', () => {
        const storage = memory()
        const later = { id: 'w', kind: 'weather', city: 'Lisbon' }
        storage.setItem(storageKey('a'), JSON.stringify({ projects: [{ ...project('p'), pieces: [later, { id: 'c', kind: 'count' }], size: 'wide' }] }))
        const board = newBoard(storage)
        board.addPiece({ kind: 'count' }, 'p')
        expect(board.projects[0].pieces[0]).toEqual(later)
        expect(board.projects[0].size).toBe('wide')
        expect(JSON.parse(storage.getItem(storageKey('a'))!).projects[0].pieces[0]).toEqual(later)

        storage.setItem(storageKey('a'), 'nonsense')
        expect(newBoard(storage).projects).toEqual([])
        expect(storage.getItem(`${storageKey('a')}-unreadable`)).toBe('nonsense')
    })

    it('shows what another tab saved, and builds on it', () => {
        const storage = memory()
        const one = newBoard(storage)
        const two = newBoard(storage)
        one.add(project('p'))
        two.reload()
        expect(ids(two)).toEqual(['p'])
        two.add(project('q'))
        one.add(project(P))
        expect(ids(one)).toEqual(['p', 'q', P])
    })
})

describe('the board and the server', () => {
    it('sends every edit', async () => {
        const fake = new FakeServer()
        const board = await joined(fake, memory())
        board.add(project(P))
        board.add(project(Q))
        const count = board.addPiece({ kind: 'count', status_id: STATUS }, P)!
        const pin = board.addPiece({ kind: 'pin', pin: { type: 'link', url: 'https://example.com', title: 'Site' } }, P)!
        board.movePieceEarlier(pin, P)
        board.setPiece(count, { kind: 'count' })
        board.setLook(P, { hue: 'clay' })
        board.swapProjects(P, Q)
        await board.sent()
        expect(board.waiting).toBe(false)
        expect(fake.held.projects).toEqual(board.projects)
        expect(ids(board)).toEqual([Q, P])

        const removed = board.projects[1]
        board.removeProject(P)
        board.restore(removed, 0)
        board.removePiece(pin)
        await board.sent()
        expect(fake.held.projects).toEqual(board.projects)
        expect(ids(board)).toEqual([P, Q])
    })

    it('adds a layout made here before the server was reached, once', async () => {
        const storage = memory()
        const before = newBoard(storage)
        before.add(project(P))
        before.addPiece({ kind: 'count' }, P)
        expect(before.waiting).toBe(false)

        const fake = new FakeServer()
        fake.make({ do: 'add_project', project_id: Q, hue: 'teal', symbol: 'folder.fill' })
        const board = await joined(fake, storage)
        expect(ids(board)).toEqual([Q, P])
        expect(fake.held.projects).toEqual(board.projects)
        expect(board.projects[1].pieces).toHaveLength(1)
        // Once only: taking one off somewhere else does not bring it back here.
        fake.make({ do: 'remove_project', project_id: P })
        const again = newBoard(storage)
        again.join(structuredClone(fake.held))
        again.take(structuredClone(fake.held))
        expect(ids(again)).toEqual([Q])
    })

    it('shows a change made elsewhere under edits not sent yet, and ignores older news', async () => {
        const fake = new FakeServer()
        const board = await joined(fake, memory())
        board.add(project(P))
        await board.sent()

        fake.failure = 'later'
        board.addPiece({ kind: 'count' }, P)
        await board.sent()
        expect(board.waiting).toBe(true)

        fake.make({ do: 'add_project', project_id: Q, hue: 'teal', symbol: 'folder.fill', position: 0 })
        board.take(structuredClone(fake.held))
        expect(ids(board)).toEqual([Q, P])
        expect(board.projects[1].pieces).toHaveLength(1)

        fake.failure = null
        board.send()
        await board.sent()
        expect(board.waiting).toBe(false)
        expect(fake.held.projects).toEqual(board.projects)
        board.take({ version: 1, projects: [] })
        expect(board.projects).toHaveLength(2)
    })

    it('sends edits made offline after a reload', async () => {
        const storage = memory()
        const fake = new FakeServer()
        const board = await joined(fake, storage)
        fake.failure = 'later'
        board.add(project(P))
        await board.sent()

        const again = newBoard(storage)
        expect(again.joined && again.waiting).toBe(true)
        expect(ids(again)).toEqual([P])
        fake.failure = null
        again.server = fake.server
        again.send()
        await again.sent()
        expect(fake.held.projects).toEqual(again.projects)
    })

    it('doubles nothing when an answer is lost', async () => {
        const fake = new FakeServer()
        const board = await joined(fake, memory())
        fake.losesAnswer = true
        board.add(project(P))
        board.addPiece({ kind: 'count' }, P)
        await board.sent()
        board.take(structuredClone(fake.held))
        expect(board.projects).toHaveLength(1)

        fake.losesAnswer = false
        board.send()
        await board.sent()
        expect(board.waiting).toBe(false)
        expect(fake.held.projects).toEqual(board.projects)
        expect(board.projects[0].pieces).toHaveLength(1)
    })

    it('does not let one refused edit hold up the rest', async () => {
        const fake = new FakeServer()
        const board = await joined(fake, memory())
        fake.refuses = Q
        fake.failure = 'later'
        board.add(project(Q))
        board.add(project(P))
        await board.sent()
        fake.failure = null
        board.send()
        await board.sent()
        expect(board.waiting).toBe(false)
        expect(ids(board)).toEqual([P])
    })

    it('waits for what a pin points at to reach the server', async () => {
        const fake = new FakeServer()
        const board = await joined(fake, memory())
        board.add(project(P))
        board.addPiece({ kind: 'pin', pin: { type: 'ticket', id: 'tmp_1' } }, P)
        await board.sent()
        expect(board.waiting).toBe(true)
        expect(fake.held.projects[0].pieces).toEqual([])

        const real = STATUS
        board.realId = (id) => (id === 'tmp_1' ? real : id)
        board.send()
        await board.sent()
        expect(board.waiting).toBe(false)
        expect(board.projects[0].pieces.map((piece) => piece.pin)).toEqual([{ type: 'ticket', id: real }])

        // One whose ticket was given up on goes, and what is behind it is sent.
        board.stillThere = (piece) => piece.pin?.id !== 'tmp_2'
        board.addPiece({ kind: 'pin', pin: { type: 'ticket', id: 'tmp_2' } }, P)
        board.setLook(P, { hue: 'rust' })
        await board.sent()
        expect(board.waiting).toBe(false)
        expect(fake.held.projects[0].hue).toBe('rust')
        expect(fake.held.projects).toEqual(board.projects)
    })

    it('stops when the session is over, and sends once signed in again', async () => {
        const fake = new FakeServer()
        const board = await joined(fake, memory())
        fake.failure = 'signedOut'
        board.add(project(P))
        await board.sent()
        expect(board.waiting).toBe(true)
        fake.failure = null
        board.send()
        await board.sent()
        expect(board.waiting).toBe(false)
    })

    it('sends what one tab could not, from another', async () => {
        const storage = memory()
        const fake = new FakeServer()
        const one = await joined(fake, storage)
        fake.failure = 'later'
        one.add(project(P))
        await one.sent()

        const two = newBoard(storage)
        two.server = fake.server
        fake.failure = null
        two.send()
        await two.sent()
        one.reload()
        expect(one.waiting).toBe(false)
        expect(fake.held.projects.map((box) => box.project_id)).toEqual([P])
        expect(fake.requests).toHaveLength(1)
    })
})
