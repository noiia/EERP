/** Case- and accent-insensitive: "miel" finds "Miel", "creme" finds "Crème". */
export const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
