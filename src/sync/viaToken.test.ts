import { describe, expect, it } from 'vitest'

import { readViaToken, withToken } from './viaToken'

// LFW-109: the one wording for a write made through an API token.

describe('withToken', () => {
    it('adds the token label to the name', () => {
        expect(withToken('You', { id: 'tok-1', label: 'CI agent' })).toBe('You (via token CI agent)')
        expect(withToken('Will', { id: null, label: 'old agent' })).toBe('Will (via token old agent)')
    })

    it('leaves the name alone for a session write, an old row without the field, or a malformed value', () => {
        expect(withToken('You', null)).toBe('You')
        expect(withToken('You', undefined)).toBe('You')
        expect(withToken('You', 'tok-1')).toBe('You')
        expect(withToken('You', { id: 'tok-1' })).toBe('You')
    })

    it('says "via a token" when the label is blank', () => {
        expect(withToken('Ann', { id: 'tok-1', label: '  ' })).toBe('Ann (via a token)')
    })
})

describe('readViaToken', () => {
    it('keeps id and label, and reads a missing or odd id as null', () => {
        expect(readViaToken({ id: 'tok-1', label: 'x' })).toEqual({ id: 'tok-1', label: 'x' })
        expect(readViaToken({ id: 7, label: 'x' })).toEqual({ id: null, label: 'x' })
        expect(readViaToken({ label: 'x' })).toEqual({ id: null, label: 'x' })
        expect(readViaToken(null)).toBeNull()
    })
})
