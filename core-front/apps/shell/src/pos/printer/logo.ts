// The company logo on receipts: converted once (online) to a 1-bit image the
// thermal printer prints as an ESC/POS raster, kept in the stored catalog so it
// still prints offline.

/** A monochrome image: `bits` is base64 of rows of ceil(width / 8) bytes, MSB first, 1 = black. */
export interface Logo { key: string; width: number; height: number; bits: string }

/** 384 dots fits 58 mm and 80 mm printers alike. */
export const MAX_W = 384
export const MAX_H = 160

/** RGBA → packed 1-bit rows: dark opaque pixels print, transparent ones stay paper. */
export function toMono(rgba: Uint8ClampedArray, width: number, height: number): Uint8Array {
  const stride = Math.ceil(width / 8)
  const out = new Uint8Array(stride * height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      const a = rgba[i + 3]! / 255
      // Luminance over a white background.
      const lum = (0.299 * rgba[i]! + 0.587 * rgba[i + 1]! + 0.114 * rgba[i + 2]!) * a + 255 * (1 - a)
      if (lum < 128) out[y * stride + (x >> 3)]! |= 0x80 >> (x & 7)
    }
  }
  return out
}

const b64 = (b: Uint8Array) => btoa(Array.from(b, (c) => String.fromCharCode(c)).join(''))
export const logoBits = (l: Logo): Uint8Array => Uint8Array.from(atob(l.bits), (c) => c.charCodeAt(0))

/** Fetches the picture and converts it; null when it can't be read or decoded. */
export async function loadLogo(pictureId: string, key: string): Promise<Logo | null> {
  try {
    const res = await fetch(`/api/pictures/${encodeURIComponent(pictureId)}`)
    if (!res.ok) return null
    const img = await createImageBitmap(await res.blob())
    const scale = Math.min(1, MAX_W / img.width, MAX_H / img.height)
    const width = Math.max(1, Math.round(img.width * scale))
    const height = Math.max(1, Math.round(img.height * scale))
    const c = document.createElement('canvas')
    c.width = width; c.height = height
    const ctx = c.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(img, 0, 0, width, height)
    return { key, width, height, bits: b64(toMono(ctx.getImageData(0, 0, width, height).data, width, height)) }
  } catch {
    return null
  }
}

/** The logo as a black-and-white PNG data URL (HTML print, previews). */
export function logoDataUrl(l: Logo): string {
  const c = document.createElement('canvas')
  c.width = l.width; c.height = l.height
  const ctx = c.getContext('2d')
  if (!ctx) return ''
  const img = ctx.createImageData(l.width, l.height)
  const bits = logoBits(l)
  const stride = Math.ceil(l.width / 8)
  for (let y = 0; y < l.height; y++) {
    for (let x = 0; x < l.width; x++) {
      const v = bits[y * stride + (x >> 3)]! & (0x80 >> (x & 7)) ? 0 : 255
      img.data.set([v, v, v, 255], (y * l.width + x) * 4)
    }
  }
  ctx.putImageData(img, 0, 0)
  return c.toDataURL('image/png')
}
