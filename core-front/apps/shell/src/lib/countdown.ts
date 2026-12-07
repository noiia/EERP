const pad = (n: number) => String(n).padStart(2, '0')

/** "29d 23:59:59" until a purge runs; clamped to zero once it is due. */
export function formatCountdown(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(s / 86400)}d ${pad(Math.floor((s % 86400) / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`
}
