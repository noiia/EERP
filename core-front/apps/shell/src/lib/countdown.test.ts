import { describe, expect, it } from 'vitest'
import { formatCountdown } from './countdown'

describe('formatCountdown', () => {
  it.each([
    [0, '0d 00:00:00'],
    [-5, '0d 00:00:00'],
    [86_400_000 + 3_723_000, '1d 01:02:03'],
    [30 * 86_400_000 - 1000, '29d 23:59:59'],
  ])('%i -> %s', (ms, want) => expect(formatCountdown(ms)).toBe(want))
})
