import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatCssColorReplacement,
  hexToRgba,
  hslToRgb,
  parseCssColorMatches,
  rgbToHsl,
} from './cssColorPicker';

describe('parseCssColorMatches', () => {
  it('parses hex, rgb/rgba, and hsl/hsla CSS color declarations accurately', () => {
    const sample = `
      #timeline .done {
        color: #7f8ea3;
      }
      #timeline .now {
        color: #FFD700;
        background: rgba(255, 215, 0, 0.2);
        border-color: hsl(210, 80%, 50%);
      }
    `;
    const matches = parseCssColorMatches(sample);
    assert.equal(matches.length, 4);

    assert.equal(matches[0].raw, '#7f8ea3');
    assert.equal(matches[0].hex6, '#7f8ea3');
    assert.equal(matches[0].format, 'hex');

    assert.equal(matches[1].raw, '#FFD700');
    assert.equal(matches[1].hex6, '#ffd700');
    assert.equal(matches[1].uppercaseHex, true);

    assert.equal(matches[2].raw, 'rgba(255, 215, 0, 0.2)');
    assert.equal(matches[2].hex6, '#ffd700');
    assert.equal(matches[2].alpha, 0.2);
    assert.equal(matches[2].format, 'rgba');

    assert.equal(matches[3].raw, 'hsl(210, 80%, 50%)');
    assert.equal(matches[3].format, 'hsl');
  });

  it('ignores non-color CSS ID selectors like #timeline or #app {', () => {
    const sample = `#app { color: #fff; } #bad { margin: 0; }`;
    const matches = parseCssColorMatches(sample);
    assert.equal(matches.length, 1);
    assert.equal(matches[0].raw, '#fff');
    assert.equal(matches[0].hex6, '#ffffff');
  });
});

describe('formatCssColorReplacement & color conversions', () => {
  it('formats hex, rgba, and hsla values cleanly', () => {
    assert.equal(formatCssColorReplacement('hex', '#3b82f6', 1, false), '#3b82f6');
    assert.equal(formatCssColorReplacement('hex', '#3b82f6', 1, true), '#3B82F6');
    assert.equal(formatCssColorReplacement('rgba', '#ffd700', 0.2), 'rgba(255, 215, 0, 0.2)');
    assert.equal(formatCssColorReplacement('rgb', '#ff0000', 1), 'rgb(255, 0, 0)');
    assert.equal(formatCssColorReplacement('hsl', '#3b82f6', 1), 'hsl(217, 91%, 60%)');
  });

  it('round-trips hex and hsl conversions reasonably', () => {
    const rgba = hexToRgba('#4f46e5');
    assert.ok(rgba);
    const hsl = rgbToHsl(rgba.r, rgba.g, rgba.b);
    const back = hslToRgb(hsl.h, hsl.s, hsl.l);
    assert.ok(Math.abs(back.r - rgba.r) <= 3);
    assert.ok(Math.abs(back.g - rgba.g) <= 3);
    assert.ok(Math.abs(back.b - rgba.b) <= 3);
  });
});
