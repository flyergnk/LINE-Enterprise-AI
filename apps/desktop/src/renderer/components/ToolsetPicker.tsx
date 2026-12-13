import React, { useEffect, useRef, useState } from 'react';
import { HERMES_CATALOG_TOOLSETS } from '@line-agent/contracts';

type ToolsetPickerProps = {
  value: string[];
  onChange(next: string[]): void;
  disabled?: boolean;
  /** The dropdown suggestions; a selected name outside this list stays visible as an extra option. */
  catalog?: readonly string[];
  ariaLabel: string;
  noneLabel: string;
  countLabel(count: number): string;
  removeLabel(name: string): string;
};

/**
 * Dropdown multi-select for Hermes toolset names (stage 10): the admin picks from a curated catalog instead of
 * typing names. Selected names show as removable chips; the listbox keeps the selection open for multi-picking.
 * All labels arrive from the caller so the component stays free of the i18n hook and can be reused by the
 * global-policy card later. It performs no validation: catalog membership is a UX suggestion, not a boundary.
 */
export function ToolsetPicker({
  value, onChange, disabled = false, catalog = HERMES_CATALOG_TOOLSETS,
  ariaLabel, noneLabel, countLabel, removeLabel,
}: ToolsetPickerProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  // A mousedown anywhere outside the picker dismisses the panel (mousedown, so the dismissing click does not
  // also hit whatever sits under the panel).
  useEffect(() => {
    if (!open) return;
    const onDocumentMouseDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDocumentMouseDown);
    return () => { document.removeEventListener('mousedown', onDocumentMouseDown); };
  }, [open]);

  // Catalog names first, then stored names outside the catalog: they must stay visible and deselectable so a
  // save never silently drops them.
  const optionNames = [...catalog, ...value.filter((name) => !catalog.includes(name))];

  function toggle(name: string) {
    if (disabled) return;
    onChange(value.includes(name) ? value.filter((item) => item !== name) : [...value, name]);
  }

  function removeChip(name: string) {
    if (disabled) return;
    onChange(value.filter((item) => item !== name));
  }

  function onKeyDown(event: React.KeyboardEvent) {
    if (event.key !== 'Escape' || !open) return;
    event.preventDefault();
    setOpen(false);
    buttonRef.current?.focus();
  }

  return <div className="toolset-picker" ref={rootRef} onKeyDown={onKeyDown}>
    <button type="button" ref={buttonRef} className="toolset-picker-button"
      aria-haspopup="listbox" aria-expanded={open} aria-label={ariaLabel} disabled={disabled}
      onClick={() => setOpen((current) => !current)}>
      {value.length === 0 ? noneLabel : countLabel(value.length)}
    </button>
    {value.length > 0 && <div className="hermes-toolset-chips toolset-picker-chips">
      {value.map((name) => <span className="hermes-toolset-chip toolset-picker-chip" key={name}>
        <code>{name}</code>
        <button type="button" className="toolset-picker-chip-remove" aria-label={removeLabel(name)} disabled={disabled} onClick={() => removeChip(name)}>×</button>
      </span>)}
    </div>}
    {open && <div className="toolset-picker-panel" role="listbox" aria-multiselectable="true" aria-label={ariaLabel}>
      {optionNames.map((name) => {
        const selected = value.includes(name);
        return <div className={`toolset-picker-option${selected ? ' is-selected' : ''}`} role="option" aria-selected={selected} aria-disabled={disabled} key={name} onClick={() => toggle(name)}>
          <span className="toolset-picker-check" aria-hidden="true">{selected ? '✓' : ''}</span>
          <code>{name}</code>
        </div>;
      })}
    </div>}
  </div>;
}
