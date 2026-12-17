import { describe, expect, it } from 'vitest'
import { imageSize, videoSeconds } from './media'

function png(w: number, h: number): Uint8Array {
  const b = new Uint8Array(33)
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52])
  new DataView(b.buffer).setUint32(16, w)
  new DataView(b.buffer).setUint32(20, h)
  return b
}

function jpeg(w: number, h: number): Uint8Array {
  // SOI, an APP0 segment of 16 bytes, then SOF0.
  const b = new Uint8Array(2 + 18 + 19)
  b.set([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10], 0)
  const s = 20
  b.set([0xff, 0xc0, 0x00, 0x11, 0x08], s)
  new DataView(b.buffer).setUint16(s + 5, h)
  new DataView(b.buffer).setUint16(s + 7, w)
  return b
}

function mp4(timescale: number, duration: number): Uint8Array {
  const box = (type: string, body: Uint8Array) => {
    const b = new Uint8Array(8 + body.length)
    new DataView(b.buffer).setUint32(0, b.length)
    b.set([...type].map((c) => c.charCodeAt(0)), 4)
    b.set(body, 8)
    return b
  }
  const mvhd = new Uint8Array(100)
  new DataView(mvhd.buffer).setUint32(12, timescale)
  new DataView(mvhd.buffer).setUint32(16, duration)
  const ftyp = box('ftyp', new Uint8Array(8))
  const moov = box('moov', box('mvhd', mvhd))
  const out = new Uint8Array(ftyp.length + moov.length)
  out.set(ftyp)
  out.set(moov, ftyp.length)
  return out
}

describe('reading media headers', () => {
  it('reads PNG and JPEG sizes', () => {
    expect(imageSize(png(3000, 2000))).toEqual({ width: 3000, height: 2000 })
    expect(imageSize(jpeg(2400, 1600))).toEqual({ width: 2400, height: 1600 })
    expect(imageSize(new Uint8Array([1, 2, 3]))).toBeNull()
  })
  it('reads an MP4/MOV length from moov > mvhd', () => {
    expect(videoSeconds(mp4(600, 6000))).toBe(10)
    expect(videoSeconds(new Uint8Array(16))).toBeNull()
  })
})
