// Reads the camera settings a JPEG carries (EXIF), so the exposure controls start from how it was really shot.
import type { ShotInfo } from '../state/types';

export function readShot(buf: ArrayBuffer): ShotInfo | null {
  try {
    return parse(new DataView(buf));
  } catch {
    return null; // truncated or malformed metadata is the same as none
  }
}

function parse(d: DataView): ShotInfo | null {
  if (d.getUint16(0) !== 0xffd8) return null;
  let p = 2;
  while (p + 4 < d.byteLength) {
    const marker = d.getUint16(p);
    const len = d.getUint16(p + 2);
    if (marker === 0xffe1 && d.getUint32(p + 4) === 0x45786966) return tiff(d, p + 10);
    if (marker === 0xffda || (marker & 0xff00) !== 0xff00) return null;
    p += 2 + len;
  }
  return null;
}

function tiff(d: DataView, base: number): ShotInfo | null {
  const le = d.getUint16(base) === 0x4949;
  const u16 = (o: number) => d.getUint16(base + o, le);
  const u32 = (o: number) => d.getUint32(base + o, le);
  const tags = (ifd: number) => {
    const m = new Map<number, number>(); // tag -> entry offset
    for (let i = 0, n = u16(ifd); i < n; i++) m.set(u16(ifd + 2 + i * 12), ifd + 2 + i * 12);
    return m;
  };
  const num = (m: Map<number, number>, tag: number): number | undefined => {
    const e = m.get(tag);
    if (e === undefined) return undefined;
    const type = u16(e + 2);
    let v: number;
    if (type === 3) v = u16(e + 8);
    else if (type === 4) v = u32(e + 8);
    else if (type === 5) v = u32(u32(e + 8)) / u32(u32(e + 8) + 4);
    else return undefined;
    return Number.isFinite(v) && v > 0 ? v : undefined;
  };
  const text = (m: Map<number, number>, tag: number) => {
    const e = m.get(tag);
    if (e === undefined || u16(e + 2) !== 2) return undefined;
    const n = u32(e + 4);
    const o = n > 4 ? u32(e + 8) : e + 8;
    let s = '';
    for (let i = 0; i < Math.min(n, 64); i++) {
      const c = d.getUint8(base + o + i);
      if (!c) break;
      s += String.fromCharCode(c);
    }
    return s.trim() || undefined;
  };
  const root = tags(u32(4));
  const camera = text(root, 0x0110);
  const at = root.get(0x8769);
  if (at === undefined) return camera ? { camera } : null;
  const ex = tags(u32(at + 8));
  const real = num(ex, 0x920a);
  let focal = num(ex, 0xa405); // already 35 mm equivalent
  if (!focal && real) {
    // sensor width from pixel pitch, when the file has it
    const res = num(ex, 0xa20e);
    const px = num(ex, 0xa002);
    const unit = num(ex, 0xa210) === 3 ? 10 : 25.4;
    const sensor = res && px ? (px / res) * unit : 0;
    focal = sensor > 3 && sensor < 60 ? (real * 36) / sensor : real;
  }
  const shot: ShotInfo = { camera, shutter: num(ex, 0x829a), fnumber: num(ex, 0x829d), iso: num(ex, 0x8827), focal };
  return shot.camera || shot.shutter || shot.fnumber || shot.iso || shot.focal ? shot : null;
}
