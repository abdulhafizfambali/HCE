import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isNewerSemver, parseSemver } from './versionCompare.ts';

describe('parseSemver', () => {
  it('parses standard semver strings with or without leading v', () => {
    assert.deepEqual(parseSemver('1.2.3'), { major: 1, minor: 2, patch: 3 });
    assert.deepEqual(parseSemver('v2.10.4-beta.1'), { major: 2, minor: 10, patch: 4 });
  });

  it('returns null for malformed version strings', () => {
    assert.equal(parseSemver('latest'), null);
    assert.equal(parseSemver('1.2'), null);
  });
});

describe('isNewerSemver', () => {
  it('detects newer major, minor, and patch versions accurately', () => {
    assert.equal(isNewerSemver('2.0.0', '1.9.9'), true);
    assert.equal(isNewerSemver('1.3.0', '1.2.9'), true);
    assert.equal(isNewerSemver('v1.2.4', '1.2.3'), true);
  });

  it('returns false when versions are equal, older, or invalid', () => {
    assert.equal(isNewerSemver('1.2.3', '1.2.3'), false);
    assert.equal(isNewerSemver('1.2.2', '1.2.3'), false);
    assert.equal(isNewerSemver('invalid', '1.2.3'), false);
  });
});
