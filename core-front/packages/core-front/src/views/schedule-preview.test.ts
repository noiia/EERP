import { describe, expect, it } from 'vitest'
import { describeSchedule } from './schedule-preview'

describe('describeSchedule', () => {
  it.each([
    ['', 'Runs once'],
    ['0 6 * * 1-5', 'Every weekday at 06:00'],
    ['30 7 * * *', 'Every day at 07:30'],
    ['0 9 * * 1', 'Every Monday at 09:00'],
    ['0 9 * * 0', 'Every Sunday at 09:00'],
    ['15 2 1 * *', 'On day 1 of every month at 02:15'],
    ['5 * * * *', 'Every hour at minute 5'],
    ['*/15 * * * *', 'Every 15 minutes'],
    ['@daily', 'Every day at 00:00'],
    ['0 6 * 1,7 *', 'Custom schedule: 0 6 * 1,7 *'],
    ['nope', 'Invalid schedule'],
    ['0 6 * *', 'Invalid schedule'],
    ['@sometimes', 'Invalid schedule'],
  ])('%s → %s', (expr, want) => {
    expect(describeSchedule(expr)).toBe(want)
  })

  it('translates the msgid before filling it', () => {
    const t = (s: string) => (s === 'Every weekday at {time}' ? 'Chaque jour ouvré à {time}' : s)
    expect(describeSchedule('0 6 * * 1-5', t)).toBe('Chaque jour ouvré à 06:00')
  })
})
