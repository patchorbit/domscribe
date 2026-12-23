import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { TELEMETRY_AGENTS } from '@domscribe/core';

import { detectAgent, detectFramework } from './detect.js';

describe('detectAgent', () => {
  it.each([
    ['claude-code', 'claude-code'],
    ['Claude Desktop', 'claude-code'],
    ['codex-mcp-client', 'codex'],
    ['gemini-cli', 'gemini'],
    ['Kiro', 'kiro'],
    ['GitHub Copilot', 'copilot'],
    ['Visual Studio Code', 'copilot'],
    ['cursor-vscode', 'cursor'],
    ['Cursor (claude)', 'cursor'],
    ['acme-secret-agent', 'other'],
    ['', 'other'],
    [undefined, 'other'],
  ])('should map %s to %s', (name, expected) => {
    expect(detectAgent(name)).toBe(expected);
  });

  it('should leave names already on the list unchanged', () => {
    expect(TELEMETRY_AGENTS.map(detectAgent)).toEqual([...TELEMETRY_AGENTS]);
  });
});

describe('detectFramework', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'domscribe-detect-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it.each([
    [{ dependencies: { react: '19', next: '16' } }, 'next'],
    [{ dependencies: { vue: '3' }, devDependencies: { nuxt: '4' } }, 'nuxt'],
    [{ devDependencies: { vue: '3' } }, 'vue'],
    [{ dependencies: { react: '19' } }, 'react'],
    [{ dependencies: { svelte: '5' } }, 'other'],
    [{ name: 'next' }, 'other'],
    [null, 'other'],
  ])('should map %j to %s', (pkg, expected) => {
    writeFileSync(path.join(root, 'package.json'), JSON.stringify(pkg));

    expect(detectFramework(root)).toBe(expected);
  });

  it('should return other when package.json is missing or invalid', () => {
    expect(detectFramework(root)).toBe('other');

    writeFileSync(path.join(root, 'package.json'), '{');

    expect(detectFramework(root)).toBe('other');
  });
});
