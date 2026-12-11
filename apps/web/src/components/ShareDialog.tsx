import { Trash2, UserPlus } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { ApiClient } from '../lib/api';
import { relativeTime } from '../lib/format';
import type { ProjectDetail, ProjectMember, ShareCandidate } from '../types';
import { InlineError, LoadingBlock } from './Feedback';
import { Modal } from './Modal';

type Access = 'editor' | 'viewer';
type RequestScope = { page: number; memberList: number; paging: boolean; saving: boolean };
type PickerState = { people: ShareCandidate[]; nextAfter: string | null; loading: boolean; failed: boolean };
const initialPicker: PickerState = { people: [], nextAfter: null, loading: true, failed: false };

export function ShareDialog({ open, onClose, api, project }: { open: boolean; onClose: () => void; api: ApiClient; project: ProjectDetail }) {
  return <Modal open={open} onClose={onClose} title="Share this project">
    {open && <SharePeople key={project.hash} api={api} hash={project.hash} canManage={project.canManage}/>}
  </Modal>;
}

function SharePeople({ api, hash, canManage }: { api: ApiClient; hash: string; canManage: boolean }) {
  const radioName = useId();
  const scope = useRef<RequestScope | null>(null);
  const [picker, setPicker] = useState(initialPicker);
  const [members, setMembers] = useState<ProjectMember[] | null>(null);
  const [membersFailed, setMembersFailed] = useState(false);
  const [subject, setSubject] = useState<string | null>(null);
  const [role, setRole] = useState<Access>('editor');
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const selected = picker.people.find((person) => person.id === subject && !person.isMember);

  const loadMembers = useCallback(async (active: RequestScope) => {
    const request = ++active.memberList;
    setMembersFailed(false);
    try {
      const result = await api.listMembers(hash);
      if (scope.current === active && request === active.memberList) setMembers(result.members);
    } catch {
      if (scope.current === active && request === active.memberList) setMembersFailed(true);
    }
  }, [api, hash]);

  const loadPage = useCallback(async (active: RequestScope, after: string | null) => {
    const request = ++active.page;
    active.paging = true;
    setPicker((current) => after === null ? initialPicker : { ...current, loading: true, failed: false });
    try {
      const { people, nextAfter } = await api.listShareCandidates(hash, after ?? undefined);
      if (scope.current !== active || request !== active.page) return;
      setPicker((current) => {
        const seen = new Set(current.people.map((person) => person.id));
        return {
          people: after === null ? people : [...current.people, ...people.filter((person) => !seen.has(person.id))],
          nextAfter, loading: false, failed: false
        };
      });
    } catch {
      if (scope.current === active && request === active.page) {
        setPicker((current) => ({ ...current, loading: false, failed: true }));
      }
    } finally {
      if (request === active.page) active.paging = false;
    }
  }, [api, hash]);

  useEffect(() => {
    const active: RequestScope = { page: 0, memberList: 0, paging: false, saving: false };
    scope.current = active;
    setPicker(initialPicker);
    setSubject(null);
    setMembers(null);
    setSaving(false);
    setActionError(null);
    void loadMembers(active);
    if (canManage) void loadPage(active, null);
    return () => { scope.current = null; };
  }, [canManage, loadMembers, loadPage]);

  function morePeople() {
    const active = scope.current;
    if (active && !active.paging && !picker.loading) void loadPage(active, picker.nextAfter);
  }

  const pageButton = (picker.failed || picker.nextAfter !== null) && <button className="plain-button" type="button" aria-disabled={picker.loading} onClick={morePeople}>
    {picker.failed ? 'Retry' : 'Load more'}
  </button>;

  async function changeAccess(action: () => Promise<unknown>, error: string, onSaved?: (active: RequestScope) => void) {
    const active = scope.current;
    if (!active || active.saving) return;
    active.saving = true;
    setSaving(true);
    setActionError(null);
    try {
      await action();
      if (scope.current !== active) return;
      onSaved?.(active);
      await loadMembers(active);
    } catch {
      if (scope.current === active) setActionError(error);
    } finally {
      if (scope.current === active) {
        active.saving = false;
        setSaving(false);
      }
    }
  }

  function add(event: FormEvent) {
    event.preventDefault();
    if (!selected) return;
    void changeAccess(() => api.addMember(hash, selected.id, role), 'Could not add this person.', () => {
      setPicker((current) => ({
        ...current, people: current.people.map((person) => person.id === selected.id ? { ...person, isMember: true } : person)
      }));
      setSubject(null);
    });
  }

  function remove(member: ProjectMember, name: string) {
    if (!confirm(`Remove ${name} from this project?`)) return;
    void changeAccess(() => api.removeMember(hash, member.id), 'Could not remove this member.', (active) => {
      // Member IDs are local, while candidate IDs are subjects. Refresh membership flags from the server.
      setSubject(null);
      void loadPage(active, null);
    });
  }

  return <div className="share-people">
    {canManage && <form className="share-picker" onSubmit={add}>
      <fieldset className="share-picker__group" disabled={saving}>
        <legend>Add people</legend>
        {picker.people.length > 0 && <div className="share-picker__list">
          {picker.people.map((person) => <label className="share-picker__person" key={person.id}>
            <input type="radio" name={radioName} checked={subject === person.id} disabled={person.isMember} onChange={() => setSubject(person.id)}/>
            <span className="share-picker__identity"><strong>{person.name}</strong><span>{person.email}</span></span>
            {person.isMember && <span className="share-picker__member">Member</span>}
          </label>)}
          {pageButton && <div className="share-picker__page">{pageButton}</div>}
        </div>}
        <InlineError message={picker.failed ? 'Could not load people.' : null}/>
        {picker.loading && <LoadingBlock label="Loading people"/>}
        {!picker.loading && !picker.failed && picker.people.length === 0 && picker.nextAfter === null && <p className="share-picker__empty" role="status">No people to add.</p>}
        {picker.people.length === 0 && pageButton}
      </fieldset>
      <div className="share-picker__actions">
        <label className="field"><span>Access</span><select value={role} disabled={saving} onChange={(event) => setRole(event.target.value as Access)}>
          <option value="editor">Editor</option><option value="viewer">Viewer</option>
        </select></label>
        <button className="primary-button" type="submit" disabled={!selected || saving}><UserPlus size={14} aria-hidden="true"/> Add</button>
      </div>
    </form>}
    <InlineError message={actionError}/>
    {membersFailed ? <>
      <InlineError message="Could not load project members."/>
      <button className="plain-button" type="button" disabled={saving} onClick={() => { if (scope.current) void loadMembers(scope.current); }}>Retry members</button>
    </> : members === null && <LoadingBlock label="Loading members"/>}
    {members && <div className="rule-list" role="group" aria-label="Project members">{members.map((member) => {
      const name = member.displayName?.trim() || member.username;
      return <div className="rule-row" key={member.id}>
        <span className="avatar" aria-hidden="true">{name.slice(0, 2).toUpperCase()}</span>
        <div><strong>{name}</strong><small>Added {relativeTime(member.addedAt)}</small></div>
        {member.role === 'owner' || !canManage ? <span className="status-label">{member.role}</span> : <select className="compact-select" aria-label={`Access for ${name}`} value={member.role} disabled={saving}
          onChange={(event) => {
            const nextRole = event.target.value as Access;
            void changeAccess(() => api.updateMember(hash, member.id, nextRole), 'Could not update access.');
          }}><option value="editor">Editor</option><option value="viewer">Viewer</option></select>}
        {canManage && member.role !== 'owner' && <button className="icon-button icon-button--danger" type="button" disabled={saving} onClick={() => remove(member, name)} aria-label={`Remove ${name}`}><Trash2 size={14} aria-hidden="true"/></button>}
      </div>;
    })}</div>}
  </div>;
}
