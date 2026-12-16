export const srgbToLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
export const linearToSrgb = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);

export function hexToRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return [1, 1, 1];
  const v = parseInt(m[1], 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}
export function rgbToHex(r: number, g: number, b: number): string {
  const c = (x: number) => Math.round(Math.max(0, Math.min(1, x)) * 255).toString(16).padStart(2, '0');
  return '#' + c(r) + c(g) + c(b);
}

/** Black-body colour (Tanner Helland fit) as sRGB 0..1. */
export function kelvinToSrgb(kelvin: number): [number, number, number] {
  const t = Math.max(1000, Math.min(40000, kelvin)) / 100;
  let r: number, g: number, b: number;
  if (t <= 66) {
    r = 255;
    g = 99.4708025861 * Math.log(t) - 161.1195681661;
    b = t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  } else {
    r = 329.698727446 * Math.pow(t - 60, -0.1332047592);
    g = 288.1221695283 * Math.pow(t - 60, -0.0755148492);
    b = 255;
  }
  const c = (x: number) => Math.max(0, Math.min(255, x)) / 255;
  return [c(r), c(g), c(b)];
}

const luminance = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** Linear-light colour of a light, normalised to unit luminance so colour never changes brightness. */
export function lightLinearColor(mode: 'kelvin' | 'rgb', kelvin: number, hex: string): [number, number, number] {
  const s = mode === 'kelvin' ? kelvinToSrgb(kelvin) : hexToRgb(hex);
  const lin = s.map(srgbToLinear) as [number, number, number];
  const y = luminance(...lin);
  if (y < 1e-5) return [0, 0, 0];
  return [lin[0] / y, lin[1] / y, lin[2] / y];
}

export function lightSwatch(mode: 'kelvin' | 'rgb', kelvin: number, hex: string): string {
  if (mode === 'rgb') return hex;
  const [r, g, b] = kelvinToSrgb(kelvin);
  return rgbToHex(r, g, b);
}

/** Linear colour of a black-body light at unit luminance, so temperature never changes brightness. */
export function kelvinLinear(kelvin: number): [number, number, number] {
  const lin = kelvinToSrgb(kelvin).map(srgbToLinear) as [number, number, number];
  const y = luminance(...lin);
  return [lin[0] / y, lin[1] / y, lin[2] / y];
}
export const kelvinSwatch = (kelvin: number) => rgbToHex(...kelvinToSrgb(kelvin));
