// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HERMES_CATALOG_TOOLSETS, HERMES_TOOLSET_NAME_PATTERN } from '@line-agent/contracts';
import { ToolsetPicker } from './ToolsetPicker.js';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const CATALOG = ['web', 'search', 'todo', 'kanban'];
const LABELS = {
  ariaLabel: '工具集（下拉點選）',
  noneLabel: '尚未選擇工具',
  countLabel: (count: number) => `已選 ${count} 項`,
  removeLabel: (name: string) => `移除 ${name}`,
};

/** Renders an uncontrolled wrapper so toggling actually moves the value, the way the settings rows do. */
function renderPicker(initial: string[], extra: { disabled?: boolean; catalog?: readonly string[] } = {}) {
  const onChange = vi.fn();
  const view = render(<ToolsetPicker value={initial} onChange={onChange} catalog={extra.catalog ?? CATALOG} disabled={extra.disabled ?? false} {...LABELS} />);
  const button = screen.getByRole('button', { name: LABELS.ariaLabel }) as HTMLButtonElement;
  return { ...view, onChange, button };
}

describe('ToolsetPicker', () => {
  it('offers the shipped default catalog as validated toolset names', () => {
    expect(HERMES_CATALOG_TOOLSETS).toHaveLength(28);
    expect(new Set(HERMES_CATALOG_TOOLSETS).size).toBe(HERMES_CATALOG_TOOLSETS.length);
    for (const name of HERMES_CATALOG_TOOLSETS) expect(HERMES_TOOLSET_NAME_PATTERN.test(name), name).toBe(true);
  });

  it('labels the button by selection state with listbox semantics', () => {
    const { button } = renderPicker([]);
    expect(button.textContent).toBe('尚未選擇工具');
    expect(button.getAttribute('aria-haspopup')).toBe('listbox');
    expect(button.getAttribute('aria-expanded')).toBe('false');
  });

  it('counts the selected names in the button label', () => {
    const { button } = renderPicker(['web', 'todo']);
    expect(button.textContent).toBe('已選 2 項');
  });

  it('shows removable chips for the selected names', () => {
    const { onChange } = renderPicker(['web', 'todo']);
    expect(screen.getByText('web')).toBeTruthy();
    expect(screen.getByText('todo')).toBeTruthy();
    expect(screen.getByRole('button', { name: '移除 web' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '移除 todo' }));
    expect(onChange).toHaveBeenCalledWith(['web']);
  });

  it('opens and closes the listbox from the button and keeps aria-expanded in sync', () => {
    const { button } = renderPicker([]);
    fireEvent.click(button);
    expect(screen.getByRole('listbox')).toBeTruthy();
    expect(button.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(button);
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(button.getAttribute('aria-expanded')).toBe('false');
  });

  it('toggles options through onChange: selected names first, then newly picked names appended', () => {
    const { onChange, button } = renderPicker(['search']);
    fireEvent.click(button);
    const listbox = screen.getByRole('listbox');
    expect(within(listbox).getByRole('option', { name: 'search' }).getAttribute('aria-selected')).toBe('true');
    expect(within(listbox).getByRole('option', { name: 'web' }).getAttribute('aria-selected')).toBe('false');
    fireEvent.click(within(listbox).getByRole('option', { name: 'web' }));
    expect(onChange).toHaveBeenLastCalledWith(['search', 'web']);
    fireEvent.click(within(listbox).getByRole('option', { name: 'search' }));
    expect(onChange).toHaveBeenLastCalledWith([]);
    // The listbox stays open while multi-picking.
    expect(screen.getByRole('listbox')).toBeTruthy();
  });

  it('keeps stored names outside the catalog visible as chips and as trailing options', () => {
    const { onChange, button } = renderPicker(['legacy_tool']);
    expect(screen.getByText('legacy_tool')).toBeTruthy();
    fireEvent.click(button);
    const options = screen.getAllByRole('option');
    // Selected options carry the ✓ marker; the stored name trails the catalog.
    expect(options.map((option) => option.textContent)).toEqual([...CATALOG, '✓legacy_tool']);
    const legacy = screen.getByRole('option', { name: 'legacy_tool' });
    expect(legacy.getAttribute('aria-selected')).toBe('true');
    fireEvent.click(legacy);
    expect(onChange).toHaveBeenLastCalledWith([]);
  });

  it('closes on Escape (refocusing the button) and on a mousedown outside the picker', async () => {
    const { button } = renderPicker([]);
    fireEvent.click(button);
    expect(screen.getByRole('listbox')).toBeTruthy();
    fireEvent.keyDown(button, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(button));

    fireEvent.click(button);
    expect(screen.getByRole('listbox')).toBeTruthy();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('is inert while disabled: the button and the chip removals are unusable', () => {
    const { onChange, button } = renderPicker(['web'], { disabled: true });
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(screen.queryByRole('listbox')).toBeNull();
    const chipRemove = screen.getByRole('button', { name: '移除 web' }) as HTMLButtonElement;
    expect(chipRemove.disabled).toBe(true);
    fireEvent.click(chipRemove);
    expect(onChange).not.toHaveBeenCalled();
  });
});
