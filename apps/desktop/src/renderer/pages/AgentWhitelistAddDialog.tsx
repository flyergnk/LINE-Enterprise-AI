import React, { useEffect, useId, useState } from 'react';
import type { AgentPermissionsView } from '@line-agent/contracts';
import type { DesktopApi } from '../../preload/api.js';
import { useDesktopText, useSafeErrorText } from '../desktop-i18n.js';
import { useDialog } from './AgentExtensionsSettings.js';

const MID_PATTERN = /^u[0-9a-f]{32}$/;

export type WhitelistAddScope = { kind: 'ACCOUNT' } | { kind: 'CHAT'; chatType: 'group' | 'room'; chatId: string };
type Person = { mid: string; name: string };
type PersonList = { key: string; people: Person[] | null };

/**
 * The add dialog of the whitelist permission card. It lists the people that the database knows for the scope (group members or
 * friends of the Agent account), accepts a manual user ID, and writes the grant through `grantAgentWhitelistUser` (database only).
 */
export function AgentWhitelistAddDialog({ api, accountId, view, initialMode, initialGroupKey, onClose, onAdded }: {
  api: DesktopApi;
  accountId: string;
  view: AgentPermissionsView | null;
  initialMode: 'group' | 'direct';
  initialGroupKey: string;
  onClose: () => void;
  /** Called after the grant is written. The parent closes the dialog, reloads and selects the user and scope. */
  onAdded: (mid: string, scope: WhitelistAddScope) => void | Promise<void>;
}) {
  const desktopText = useDesktopText();
  const safeErrorText = useSafeErrorText();
  const [busy, setBusy] = useState(false);
  const dialog = useDialog(onClose, busy);
  const titleId = useId();
  const radioName = useId();
  const [mode, setMode] = useState<'group' | 'direct'>(initialMode);
  const groupChats = (view?.eligibleChats ?? []).filter((chat): chat is typeof chat & { chatType: 'group' | 'room' } => chat.chatType === 'group' || chat.chatType === 'room');
  const [groupKey, setGroupKey] = useState(() => groupChats.some((chat) => `${chat.chatType}:${chat.chatId}` === initialGroupKey)
    ? initialGroupKey : groupChats[0] ? `${groupChats[0].chatType}:${groupChats[0].chatId}` : '');
  const [selectedMid, setSelectedMid] = useState('');
  const [manual, setManual] = useState('');
  const [error, setError] = useState('');
  const [list, setList] = useState<PersonList | null>(null);

  const group = groupChats.find((chat) => `${chat.chatType}:${chat.chatId}` === groupKey) ?? null;
  const listKey = mode === 'direct' ? `direct\n${accountId}` : group ? `group\n${accountId}\n${group.chatType}\n${group.chatId}` : '';
  useEffect(() => {
    setSelectedMid('');
    if (!listKey) { setList(null); return; }
    let stale = false;
    setList({ key: listKey, people: null });
    const done = (people: Person[] | null) => { if (!stale) setList({ key: listKey, people }); };
    const failed = () => { if (!stale) { setList({ key: listKey, people: [] }); setError(desktopText('wlAddUserLoadFailed')); } };
    if (mode === 'direct') {
      void api.listFriends(accountId).then((friends) => done(friends.map((friend) => ({ mid: friend.mid, name: friend.name })))).catch(failed);
    } else if (group && typeof api.listConversationMembers === 'function') {
      void api.listConversationMembers({ accountId, chatType: group.chatType, chatId: group.chatId })
        .then((result) => done(result.members.map((member) => ({ mid: member.mid, name: member.name })))).catch(failed);
    }
    return () => { stale = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, listKey]);

  const loaded = list && list.key === listKey ? list.people : null;
  const loading = !!listKey && loaded === null;
  const covered = (mid: string): boolean => {
    const subject = view?.subjects.find((item) => item.kind === 'USER' && item.mid === mid);
    if (!subject || subject.kind !== 'USER') return false;
    if (subject.grantScope === 'ACCOUNT') return true;
    return mode === 'group' && !!group && subject.chatScopes.some((chat) => chat.chatType === group.chatType && chat.chatId === group.chatId);
  };

  const manualText = manual.trim().toLowerCase();
  const manualInvalid = manualText !== '' && !MID_PATTERN.test(manualText);
  const manualCovered = manualText !== '' && !manualInvalid && covered(manualText);
  const targetMid = manualText !== '' ? manualText : selectedMid;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy || manualInvalid || manualCovered) return;
    if (!targetMid) { setError(desktopText('wlAddNeedUser')); return; }
    if (mode === 'group' && !group) { setError(desktopText('wlAddNeedGroup')); return; }
    const scope: WhitelistAddScope = mode === 'direct' ? { kind: 'ACCOUNT' } : { kind: 'CHAT', chatType: group!.chatType, chatId: group!.chatId };
    setBusy(true); setError('');
    try {
      const result = await api.grantAgentWhitelistUser(accountId, targetMid, scope);
      if (result.type === 'error') { setError(safeErrorText(result)); setBusy(false); return; }
      await onAdded(targetMid, scope);
    } catch (caught) {
      setError(safeErrorText(caught, desktopText('wlAddFailed')));
      setBusy(false);
    }
  }

  return <div className="modal-scrim" onMouseDown={(event) => { if (!busy && event.target === event.currentTarget) onClose(); }}>
    <section ref={dialog.ref} className="modal wl-add-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} onKeyDown={dialog.onKeyDown}>
      <form onSubmit={(event) => void submit(event)} noValidate>
        <h3 id={titleId}>{desktopText('wlAddTitle')}</h3>
        <fieldset className="wl-add-users" disabled={busy}>
          <legend>{desktopText('wlAddUserLabel')}</legend>
          {loading && <p className="muted">{desktopText('wlAddUserLoading')}</p>}
          {!loading && (loaded?.length ?? 0) === 0 && <p className="muted">{desktopText('wlAddUserEmpty')}</p>}
          {!!loaded?.length && <ul className="wl-add-user-list">
            {loaded.map((person) => {
              const already = covered(person.mid);
              return <li key={person.mid}><label>
                <input type="radio" name={radioName} value={person.mid} checked={selectedMid === person.mid} disabled={already}
                  onChange={() => setSelectedMid(person.mid)} />
                <span>{person.name || person.mid} <code>{person.mid}</code>{already && <> <small className="muted">{desktopText('wlAddAlready')}</small></>}</span>
              </label></li>;
            })}
          </ul>}
        </fieldset>
        <fieldset className="wl-add-scope" disabled={busy}>
          <legend>{desktopText('wlAddScopeLabel')}</legend>
          <label><input type="radio" name={`${radioName}-scope`} checked={mode === 'group'} onChange={() => setMode('group')} />{desktopText('wlAddScopeGroup')}</label>
          <label><input type="radio" name={`${radioName}-scope`} checked={mode === 'direct'} onChange={() => setMode('direct')} />{desktopText('wlAddScopeDirect')}</label>
        </fieldset>
        {mode === 'group' && <label className="field">{desktopText('wlAddGroupLabel')}
          <select value={groupKey} disabled={busy || groupChats.length === 0} onChange={(event) => setGroupKey(event.target.value)}>
            {groupChats.length === 0 && <option value="">{desktopText('noGroups')}</option>}
            {groupChats.map((chat) => <option key={`${chat.chatType}:${chat.chatId}`} value={`${chat.chatType}:${chat.chatId}`}>{chat.title || chat.chatId}</option>)}
          </select>
        </label>}
        <label className="field">{desktopText('wlAddManualLabel')}
          <input value={manual} disabled={busy} maxLength={64} spellCheck={false} autoComplete="off" aria-invalid={manualInvalid}
            onChange={(event) => { setManual(event.target.value); setError(''); }} />
        </label>
        <p className="muted">{desktopText('wlAddManualHelp')}</p>
        {manualInvalid && <p role="alert">{desktopText('wlAddManualInvalid')}</p>}
        {manualCovered && <p className="muted" role="status">{desktopText('wlAddAlready')}</p>}
        {error && <p role="alert">{error}</p>}
        <div className="modal-actions">
          <button type="button" disabled={busy} onClick={onClose}>{desktopText('wlAddCancel')}</button>
          <button className="primary" type="submit" disabled={busy || manualInvalid || manualCovered}>{busy ? desktopText('wlAddSubmitting') : desktopText('wlAddSubmit')}</button>
        </div>
      </form>
    </section>
  </div>;
}
