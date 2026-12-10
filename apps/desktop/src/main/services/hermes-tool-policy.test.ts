import { describe, expect, it } from 'vitest';
import { HERMES_DEFAULT_TOOLSETS, HERMES_TOOL_POLICY_INVALID_CODES, resolveHermesToolPolicy } from './hermes-tool-policy.js';

// Stage 6a: the policy row resolution is a pure function — the app_settings row is admin-controlled content and must
// never reach the CLI arguments unvalidated. Every unusable row falls back to the built-in defaults.

describe('resolveHermesToolPolicy', () => {
  it('uses the built-in defaults for a missing row and reports nothing', () => {
    for (const raw of [null, undefined]) {
      const resolution = resolveHermesToolPolicy(raw);
      expect(resolution.toolsets).toEqual(['code_execution', 'todo', 'clarify']);
      expect(resolution.invalid).toBeUndefined();
    }
    expect(HERMES_DEFAULT_TOOLSETS).toEqual(['code_execution', 'todo', 'clarify']);
  });

  it('returns the stored list for a valid row, as a copy the caller can mutate', () => {
    const resolution = resolveHermesToolPolicy({ toolsets: ['terminal', 'file', 'mcp-agri_data', `a${'b'.repeat(63)}`] });
    expect(resolution.toolsets).toEqual(['terminal', 'file', 'mcp-agri_data', `a${'b'.repeat(63)}`]);
    expect(resolution.invalid).toBeUndefined();
    resolution.toolsets.push('browser');
    expect(HERMES_DEFAULT_TOOLSETS).toEqual(['code_execution', 'todo', 'clarify']);
    expect(resolveHermesToolPolicy(null).toolsets).not.toBe(resolution.toolsets);
  });

  it('falls back with the shape reason for a row that is not an object with a toolset list', () => {
    const rows: unknown[] = [['terminal'], 'terminal', 7, { nope: true }, { toolsets: 'terminal' }, { toolsets: { name: 'terminal' } }];
    for (const raw of rows) {
      const resolution = resolveHermesToolPolicy(raw);
      expect(resolution.toolsets).toEqual(['code_execution', 'todo', 'clarify']);
      expect(resolution.invalid).toBe('shape');
    }
  });

  it('falls back with the empty reason for an empty list', () => {
    const resolution = resolveHermesToolPolicy({ toolsets: [] });
    expect(resolution.toolsets).toEqual(['code_execution', 'todo', 'clarify']);
    expect(resolution.invalid).toBe('empty');
  });

  it('falls back with the limit reason for more names than the cap', () => {
    const resolution = resolveHermesToolPolicy({ toolsets: Array.from({ length: 25 }, (_unused, index) => `tool_${index}`) });
    expect(resolution.toolsets).toEqual(['code_execution', 'todo', 'clarify']);
    expect(resolution.invalid).toBe('limit');
  });

  it('falls back with the name reason for an invalid toolset name', () => {
    const names: unknown[] = ['Terminal', '1terminal', 'tool.name', 'tool name', '', 42, 'a'.repeat(65), 'tool\nname'];
    for (const name of names) {
      const resolution = resolveHermesToolPolicy({ toolsets: ['terminal', name] });
      expect(resolution.toolsets).toEqual(['code_execution', 'todo', 'clarify']);
      expect(resolution.invalid).toBe('name');
    }
  });

  it('accepts the longest valid name and the mcp- form', () => {
    expect(resolveHermesToolPolicy({ toolsets: [`a${'b'.repeat(63)}`, 'mcp-agri_data'] }).toolsets).toHaveLength(2);
  });

  it('gives every reason a distinct fixed diagnostic code that names the policy', () => {
    const codes = Object.values(HERMES_TOOL_POLICY_INVALID_CODES);
    expect(new Set(codes).size).toBe(codes.length);
    // Stage 7a adds the per-user fallback code (HERMES_USER_TOOL_POLICY_INVALID); it names the user scope of the policy.
    for (const code of codes) expect(code).toMatch(/^HERMES_(USER_)?TOOL_POLICY_(INVALID|READ)/);
  });
});