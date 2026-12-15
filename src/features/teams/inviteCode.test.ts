import { describe, expect, it } from 'vitest'

import { codeShapeProblem, describeJoinFailure, JOIN_MESSAGES, normalizeCode, waitText } from './inviteCode'

describe('invite codes as typed', () => {
    it('ignores case, spaces and dashes, as the server does', () => {
        expect(normalizeCode('abcde-fghjk')).toBe('ABCDEFGHJK')
        expect(normalizeCode('  ABCDE FGHJK \n')).toBe('ABCDEFGHJK')
        expect(normalizeCode('ab cd–ef—gh-jk')).toBe('ABCDEFGHJK')
    })

    it('says a half-pasted or misread code is not a code, before asking the server', () => {
        expect(codeShapeProblem('')).toBeUndefined()
        expect(codeShapeProblem('abcde-fghjk')).toBeUndefined()
        expect(codeShapeProblem('ABCDE')).toBe(JOIN_MESSAGES.shape)
        // 0, O, 1, I and L are never in a code.
        expect(codeShapeProblem('ABCDE-FGHJO')).toBe(JOIN_MESSAGES.shape)
        expect(codeShapeProblem('ABCDE-FGHJKM')).toBe(JOIN_MESSAGES.shape)
    })
})

describe('what a failed join says', () => {
    it('says how long to wait, rounded up', () => {
        expect(waitText(1)).toBe('1 second')
        expect(waitText(45)).toBe('45 seconds')
        expect(waitText(60)).toBe('1 minute')
        expect(waitText(61)).toBe('2 minutes')
        expect(waitText(599)).toBe('10 minutes')
    })

    it('has one plain sentence for each reason', () => {
        expect(describeJoinFailure({ ok: false, reason: 'not_found' })).toBe('No team has that code. Check it and try again.')
        expect(describeJoinFailure({ ok: false, reason: 'throttled', retryAfter: 420 })).toBe(
            'Too many wrong codes. Try again in 7 minutes.',
        )
        expect(describeJoinFailure({ ok: false, reason: 'throttled' })).toBe('Too many wrong codes. Try again later.')
        expect(describeJoinFailure({ ok: false, reason: 'offline' })).toBe(
            "Joining a team needs a connection. Try again when you're online.",
        )
        expect(describeJoinFailure({ ok: false, reason: 'signed_out' })).toMatch(/signed out/)
        expect(describeJoinFailure({ ok: false, reason: 'server' })).toMatch(/server had a problem/)
        expect(describeJoinFailure({ ok: false, reason: 'refused' })).toMatch(/didn't accept that code/)
    })
})
