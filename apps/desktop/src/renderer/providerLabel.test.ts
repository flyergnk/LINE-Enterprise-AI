import { describe, expect, it } from 'vitest';
import { PROVIDER_OPTIONS, providerLabel } from './providerLabel.js';

describe('providerLabel', () => {
  it('names every provider', () => {
    expect(providerLabel('claude')).toBe('Claude');
    expect(providerLabel('codex')).toBe('Codex');
    expect(providerLabel('agy')).toBe('AGY');
    expect(providerLabel('hermes')).toBe('Hermes');
  });

  it('offers every provider in the selectors, with Hermes last', () => {
    expect([...PROVIDER_OPTIONS]).toEqual(['claude', 'codex', 'agy', 'hermes']);
  });
});
