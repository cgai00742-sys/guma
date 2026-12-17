/**
 * The size of a photo and the length of a video, read from the file's own
 * header. No ffmpeg, no image library: Guma checks media against Etsy's
 * limits, it never changes it (CG, 17 Dec 2026: "Don't transcode inside
 * Guma").
 *
 * PNG: width and height sit in the IHDR chunk at a fixed offset.
 * JPEG: walk the markers to the first start-of-frame (SOF0..SOF15, minus the
 *       DHT/JPG/DAC markers that share the range).
 * MP4/MOV: both are ISO base-media files; the movie header box (moov > mvhd)
 *       holds a timescale and a duration in those units.
 */

export function imageSize(b: Uint8Array): { width: number; height: number } | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength)
  // PNG signature, then IHDR.
  if (b.length >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    return { width: v.getUint32(16), height: v.getUint32(20) }
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) {
        i++
        continue
      }
      const marker = b[i + 1]
      if (marker === 0xff) {
        i++
        continue
      }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2
        continue
      }
      const len = v.getUint16(i + 2)
      const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
      if (isSof) return { height: v.getUint16(i + 5), width: v.getUint16(i + 7) }
      i += 2 + len
    }
  }
  return null
}

/** Seconds, or null when no movie header is found. */
export function videoSeconds(b: Uint8Array): number | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength)
  const box = (start: number, end: number, want: string): [number, number] | null => {
    let i = start
    while (i + 8 <= end) {
      let size = v.getUint32(i)
      const type = String.fromCharCode(b[i + 4], b[i + 5], b[i + 6], b[i + 7])
      let header = 8
      if (size === 1) {
        if (i + 16 > end) return null
        size = Number(v.getBigUint64(i + 8))
        header = 16
      } else if (size === 0) size = end - i
      if (size < header) return null
      if (type === want) return [i + header, Math.min(i + size, end)]
      i += size
    }
    return null
  }
  const moov = box(0, b.length, 'moov')
  if (!moov) return null
  const mvhd = box(moov[0], moov[1], 'mvhd')
  if (!mvhd) return null
  const p = mvhd[0]
  const version = b[p]
  if (version === 1) {
    const timescale = v.getUint32(p + 20)
    const duration = Number(v.getBigUint64(p + 24))
    return timescale ? duration / timescale : null
  }
  const timescale = v.getUint32(p + 12)
  const duration = v.getUint32(p + 16)
  return timescale ? duration / timescale : null
}
