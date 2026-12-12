import { describe, expect, it } from 'vitest'
import { ApiError } from '@eerp/core-front/server'
import { attempt, toFailure } from './save-result'

describe('save-result', () => {
  it("passes Go's message through and hides anything else behind the fallback", () => {
    expect(
      toFailure(
        new ApiError({ code: 'VALIDATION_ERROR', message: 'Name is required.', status: 422 }),
        'Could not save.',
      ),
    ).toEqual({ ok: false, message: 'Name is required.' })
    expect(toFailure(new Error('ECONNREFUSED 10.0.0.3'), 'Could not save.')).toEqual({
      ok: false,
      message: 'Could not save.',
    })
  })

  it('attempt answers ok, or the failure, and never throws', async () => {
    await expect(attempt(async () => {}, 'x')).resolves.toEqual({ ok: true })
    await expect(
      attempt(async () => {
        throw new ApiError({ code: 'CONFLICT', message: 'Taken.', status: 409 })
      }, 'x'),
    ).resolves.toEqual({ ok: false, message: 'Taken.' })
    await expect(
      attempt(async () => {
        throw new Error('boom')
      }, 'x'),
    ).resolves.toEqual({ ok: false, message: 'x' })
  })
})
