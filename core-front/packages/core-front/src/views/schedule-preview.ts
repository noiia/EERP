// Plain-language preview of a cron schedule (5 fields or an @descriptor, the
// syntax Go's robfig/cron parser accepts — core/internal/cron/schedule.go).
// Go stays the validator; this only explains common shapes, the rest reads
// "Custom schedule".

const FIELD = /^(\*|\d+(-\d+)?)(\/\d+)?(,(\*|\d+(-\d+)?)(\/\d+)?)*$/
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const DESCRIPTORS: Record<string, string> = {
  '@hourly': 'Every hour',
  '@daily': 'Every day at 00:00',
  '@midnight': 'Every day at 00:00',
  '@weekly': 'Every Sunday at 00:00',
  '@monthly': 'On day 1 of every month at 00:00',
  '@yearly': 'Every 1 January at 00:00',
  '@annually': 'Every 1 January at 00:00',
}

const isNum = (s: string) => /^\d+$/.test(s)
const pad = (s: string) => s.padStart(2, '0')

/** Explain `expr` in words; `t` translates the msgids, `{x}` placeholders filled after. */
export function describeSchedule(expr: string, t: (s: string) => string = (s) => s): string {
  const e = expr.trim()
  if (e === '') return t('Runs once')
  if (e.startsWith('@')) return DESCRIPTORS[e] ? t(DESCRIPTORS[e]) : t('Invalid schedule')
  const f = e.split(/\s+/)
  if (f.length !== 5 || !f.every((x) => FIELD.test(x))) return t('Invalid schedule')
  const [min, hour, dom, mon, dow] = f
  const time = isNum(min) && isNum(hour) ? `${pad(hour)}:${pad(min)}` : ''
  const fill = (msg: string, vars: Record<string, string>) =>
    Object.entries(vars).reduce((s, [k, v]) => s.replace(`{${k}}`, v), t(msg))
  if (time && dom === '*' && mon === '*') {
    if (dow === '*') return fill('Every day at {time}', { time })
    if (dow === '1-5') return fill('Every weekday at {time}', { time })
    if (isNum(dow) && Number(dow) <= 7) return fill('Every {day} at {time}', { day: t(DAYS[Number(dow) % 7]), time })
  }
  if (time && isNum(dom) && mon === '*' && dow === '*') return fill('On day {day} of every month at {time}', { day: dom, time })
  if (isNum(min) && hour === '*' && dom === '*' && mon === '*' && dow === '*') {
    return fill('Every hour at minute {minute}', { minute: min })
  }
  const every = /^\*\/(\d+)$/.exec(min)
  if (every && [hour, dom, mon, dow].every((x) => x === '*')) return fill('Every {n} minutes', { n: every[1] })
  return fill('Custom schedule: {expr}', { expr: e })
}
