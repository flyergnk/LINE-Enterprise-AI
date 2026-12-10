// @vitest-environment jsdom
import React from 'react';
import { cleanup, render as renderPage, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocaleProvider } from './locale-context.js';
import type { Locale } from '../locale.js';
import type { EnvironmentCheckResult } from '../environment-check-protocol.js';
import { EnvironmentCheckDialog, type EnvironmentCheckState } from './EnvironmentCheck.js';

afterEach(cleanup);

function render(ui: React.ReactElement, locale: Locale = 'zh-TW') {
  return renderPage(<LocaleProvider value={{ status: 'loaded', effectiveLocale: locale, preference: locale, busy: false, error: null, retry() {}, retryRestart() {}, setPreference() {} }}>{ui}</LocaleProvider>);
}

function checkState(result: EnvironmentCheckResult): EnvironmentCheckState {
  return { result, busy: false, failed: false, installRunning: false, refresh: async () => undefined, install: vi.fn(), available: true, needsAttention: result.items.some((item) => item.status === 'missing') };
}

const hermesResult = (status: 'ok' | 'missing', version: string | null): EnvironmentCheckResult => ({ items: [{ id: 'hermes', status, version }] });

describe('EnvironmentCheckDialog hermes item', () => {
  it('shows the Hermes row with its name, purpose and version, and no install button', () => {
    render(<EnvironmentCheckDialog check={checkState(hermesResult('ok', '0.23.6'))} onClose={vi.fn()} />);
    expect(screen.getByText('Hermes Agent')).toBeTruthy();
    expect(screen.getByText('Hermes Agent 使用')).toBeTruthy();
    expect(screen.getByRole('dialog').textContent).toContain('已安裝 0.23.6');
    expect(screen.queryByRole('button', { name: '安裝' })).toBeNull();
  });
  it('explains the local install instead of offering an install button when Hermes is missing', () => {
    render(<EnvironmentCheckDialog check={checkState(hermesResult('missing', null))} onClose={vi.fn()} />);
    expect(screen.getByRole('dialog').textContent).toContain('未安裝');
    expect(screen.getByText('Hermes Agent 由本機安裝與管理，應用不提供安裝程式。')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '安裝' })).toBeNull();
  });
});