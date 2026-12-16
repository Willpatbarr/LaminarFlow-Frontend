import { afterEach, describe, expect, it } from 'vitest'

import { forgetPicks, readStoredPick, writeStoredPick } from './pickStorage'

afterEach(() => {
    localStorage.clear()
    sessionStorage.clear()
})

describe('where the pick is kept (LFW-3)', () => {
    it('keeps it per account, in this tab and for the next tab', () => {
        writeStoredPick('acc-a', { team: 't-1', project: 'p-1' })
        expect(readStoredPick('acc-a')).toEqual({ team: 't-1', project: 'p-1' })
        expect(readStoredPick('acc-b')).toBeNull()
        expect(JSON.parse(sessionStorage.getItem('lf-pick-acc-a')!)).toEqual({ team: 't-1', project: 'p-1' })
        expect(JSON.parse(localStorage.getItem('lf-pick-acc-a')!)).toEqual({ team: 't-1', project: 'p-1' })
    })

    it('prefers this tab’s own pick over the newest from another tab', () => {
        localStorage.setItem('lf-pick-acc-a', JSON.stringify({ team: 'all', project: null }))
        expect(readStoredPick('acc-a')).toEqual({ team: 'all', project: null })
        sessionStorage.setItem('lf-pick-acc-a', JSON.stringify({ team: 't-2', project: null }))
        expect(readStoredPick('acc-a')).toEqual({ team: 't-2', project: null })
    })

    it('ignores what it cannot read', () => {
        localStorage.setItem('lf-pick-acc-a', '{not json')
        expect(readStoredPick('acc-a')).toBeNull()
        localStorage.setItem('lf-pick-acc-a', JSON.stringify({ team: 3 }))
        expect(readStoredPick('acc-a')).toBeNull()
    })

    it('forgets every account but the one kept, in both places', () => {
        writeStoredPick('acc-a', { team: 't-1', project: null })
        writeStoredPick('acc-b', { team: 't-2', project: null })
        forgetPicks('acc-b')
        expect(readStoredPick('acc-a')).toBeNull()
        expect(readStoredPick('acc-b')).toEqual({ team: 't-2', project: null })
        forgetPicks()
        expect(readStoredPick('acc-b')).toBeNull()
        expect(sessionStorage.length).toBe(0)
    })
})
