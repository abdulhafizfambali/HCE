export type CssColorFormat = 'hex' | 'rgb' | 'rgba' | 'hsl' | 'hsla';

export interface CssColorMatch {
  from: number;
  to: number;
  raw: string;
  cssColor: string;
  hex6: string;
  alpha: number;
  r: number;
  g: number;
  b: number;
  format: CssColorFormat;
  uppercaseHex: boolean;
}

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

function clampAlpha(a: number): number {
  if (!Number.isFinite(a)) return 1;
  return Math.max(0, Math.min(1, Math.round(a * 100) / 100));
}

export function rgbToHex6(r: number, g: number, b: number): string {
  const toHex = (v: number) => clampByte(v).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export function hexToRgba(hex: string): { r: number; g: number; b: number; alpha: number } | null {
  const clean = hex.replace(/^#/, '').trim();
  if (clean.length === 3 || clean.length === 4) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    const a = clean.length === 4 ? parseInt(clean[3] + clean[3], 16) / 255 : 1;
    if ([r, g, b, a].some(Number.isNaN)) return null;
    return { r, g, b, alpha: clampAlpha(a) };
  }
  if (clean.length === 6 || clean.length === 8) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    const a = clean.length === 8 ? parseInt(clean.slice(6, 8), 16) / 255 : 1;
    if ([r, g, b, a].some(Number.isNaN)) return null;
    return { r, g, b, alpha: clampAlpha(a) };
  }
  return null;
}

export function rgbToHsl(r: number, g: number, b: number): { h: number; s: number; l: number } {
  const rn = clampByte(r) / 255;
  const gn = clampByte(g) / 255;
  const bn = clampByte(b) / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;

  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === rn) {
      h = (gn - bn) / d + (gn < bn ? 6 : 0);
    } else if (max === gn) {
      h = (bn - rn) / d + 2;
    } else {
      h = (rn - gn) / d + 4;
    }
    h /= 6;
  }

  return {
    h: Math.round(h * 360),
    s: Math.round(s * 100),
    l: Math.round(l * 100),
  };
}

export function hslToRgb(h: number, s: number, l: number): { r: number; g: number; b: number } {
  const hn = (((h % 360) + 360) % 360) / 360;
  const sn = Math.max(0, Math.min(100, s)) / 100;
  const ln = Math.max(0, Math.min(100, l)) / 100;

  if (sn === 0) {
    const val = clampByte(ln * 255);
    return { r: val, g: val, b: val };
  }

  const hue2rgb = (p: number, q: number, t: number) => {
    let tn = t;
    if (tn < 0) tn += 1;
    if (tn > 1) tn -= 1;
    if (tn < 1 / 6) return p + (q - p) * 6 * tn;
    if (tn < 1 / 2) return q;
    if (tn < 2 / 3) return p + (q - p) * (2 / 3 - tn) * 6;
    return p;
  };

  const q = ln < 0.5 ? ln * (1 + sn) : ln + sn - ln * sn;
  const p = 2 * ln - q;
  return {
    r: clampByte(hue2rgb(p, q, hn + 1 / 3) * 255),
    g: clampByte(hue2rgb(p, q, hn) * 255),
    b: clampByte(hue2rgb(p, q, hn - 1 / 3) * 255),
  };
}

function parsePercentOrNumber(token: string, maxVal: number): number | null {
  const trimmed = token.trim();
  if (trimmed.endsWith('%')) {
    const pct = parseFloat(trimmed.slice(0, -1));
    if (!Number.isFinite(pct)) return null;
    return (pct / 100) * maxVal;
  }
  const num = parseFloat(trimmed);
  return Number.isFinite(num) ? num : null;
}

const CSS_COLOR_REGEX =
  /(?<![\w-])(#[0-9a-fA-F]{3,8}\b|rgba?\(\s*[^)]+\s*\)|hsla?\(\s*[^)]+\s*\))/g;

export function parseCssColorMatches(text: string): CssColorMatch[] {
  const results: CssColorMatch[] = [];
  CSS_COLOR_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = CSS_COLOR_REGEX.exec(text)) !== null) {
    const raw = match[1];
    const from = match.index;
    const to = from + raw.length;

    // Ignore CSS ID selectors like "#timeline" (only hex lengths 3, 4, 6, 8 are valid CSS hex colors)
    if (raw.startsWith('#')) {
      const hexBody = raw.slice(1);
      if (![3, 4, 6, 8].includes(hexBody.length)) continue;
      // If immediately followed by '-', '.' or identifier characters (e.g. #deadbeef-foo), skip
      const nextChar = text[to] ?? '';
      if (/[\w-]/.test(nextChar)) continue;
      // Avoid matching HTML/CSS id selectors directly preceded by selector punctuation without property value context when inside `<div id=` or `#abc {`
      const afterSlice = text.slice(to, to + 12);
      if (/^\s*[{.]/.test(afterSlice)) continue;

      const parsed = hexToRgba(raw);
      if (!parsed) continue;
      results.push({
        from,
        to,
        raw,
        cssColor: `rgba(${parsed.r}, ${parsed.g}, ${parsed.b}, ${parsed.alpha})`,
        hex6: rgbToHex6(parsed.r, parsed.g, parsed.b),
        alpha: parsed.alpha,
        r: parsed.r,
        g: parsed.g,
        b: parsed.b,
        format: 'hex',
        uppercaseHex: /[A-F]/.test(hexBody) && !/[a-f]/.test(hexBody),
      });
      continue;
    }

    const lower = raw.toLowerCase();
    if (lower.startsWith('rgb')) {
      const isRgba = lower.startsWith('rgba(');
      const inner = raw.slice(raw.indexOf('(') + 1, -1);
      const parts = inner.includes(',') ? inner.split(',') : inner.trim().split(/[\s/]+/);
      if (parts.length < 3) continue;
      const r = parsePercentOrNumber(parts[0], 255);
      const g = parsePercentOrNumber(parts[1], 255);
      const b = parsePercentOrNumber(parts[2], 255);
      const a = parts[3] !== undefined ? parsePercentOrNumber(parts[3], 1) : 1;
      if (r === null || g === null || b === null || a === null) continue;
      const rc = clampByte(r);
      const gc = clampByte(g);
      const bc = clampByte(b);
      const ac = clampAlpha(a);
      results.push({
        from,
        to,
        raw,
        cssColor: `rgba(${rc}, ${gc}, ${bc}, ${ac})`,
        hex6: rgbToHex6(rc, gc, bc),
        alpha: ac,
        r: rc,
        g: gc,
        b: bc,
        format: isRgba || ac < 1 ? 'rgba' : 'rgb',
        uppercaseHex: false,
      });
      continue;
    }

    if (lower.startsWith('hsl')) {
      const isHsla = lower.startsWith('hsla(');
      const inner = raw.slice(raw.indexOf('(') + 1, -1);
      const parts = inner.includes(',') ? inner.split(',') : inner.trim().split(/[\s/]+/);
      if (parts.length < 3) continue;
      const h = parseFloat(parts[0].replace(/deg$/i, ''));
      const s = parseFloat(parts[1].replace('%', ''));
      const l = parseFloat(parts[2].replace('%', ''));
      const a = parts[3] !== undefined ? parsePercentOrNumber(parts[3], 1) : 1;
      if (!Number.isFinite(h) || !Number.isFinite(s) || !Number.isFinite(l) || a === null) continue;
      const { r, g, b } = hslToRgb(h, s, l);
      const ac = clampAlpha(a);
      results.push({
        from,
        to,
        raw,
        cssColor: `rgba(${r}, ${g}, ${b}, ${ac})`,
        hex6: rgbToHex6(r, g, b),
        alpha: ac,
        r,
        g,
        b,
        format: isHsla || ac < 1 ? 'hsla' : 'hsl',
        uppercaseHex: false,
      });
    }
  }

  return results;
}

export function formatCssColorReplacement(
  format: CssColorFormat,
  hex6: string,
  alpha: number,
  uppercaseHex = false
): string {
  const parsed = hexToRgba(hex6) ?? { r: 0, g: 0, b: 0, alpha: 1 };
  const clampedA = clampAlpha(alpha);
  const cleanHex = rgbToHex6(parsed.r, parsed.g, parsed.b);
  const formattedHex = uppercaseHex ? cleanHex.toUpperCase() : cleanHex.toLowerCase();

  if (format === 'hex') {
    if (clampedA >= 0.999) {
      return formattedHex;
    }
    const alphaByte = Math.round(clampedA * 255)
      .toString(16)
      .padStart(2, '0');
    return `${formattedHex}${uppercaseHex ? alphaByte.toUpperCase() : alphaByte}`;
  }

  if (format === 'rgb' || format === 'rgba') {
    if (format === 'rgb' && clampedA >= 0.999) {
      return `rgb(${parsed.r}, ${parsed.g}, ${parsed.b})`;
    }
    return `rgba(${parsed.r}, ${parsed.g}, ${parsed.b}, ${clampedA})`;
  }

  const hsl = rgbToHsl(parsed.r, parsed.g, parsed.b);
  if (format === 'hsl' && clampedA >= 0.999) {
    return `hsl(${hsl.h}, ${hsl.s}%, ${hsl.l}%)`;
  }
  return `hsla(${hsl.h}, ${hsl.s}%, ${hsl.l}%, ${clampedA})`;
}
