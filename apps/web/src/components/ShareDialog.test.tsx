import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiClient } from '../lib/api';
import type { ProjectDetail, ProjectMember, ShareCandidate } from '../types';
import { ShareDialog } from './ShareDialog';

vi.mock('./Modal', () => ({ Modal: ({ open, children }: { open: boolean; children: ReactNode }) => open ? <div role="dialog">{children}</div> : null }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const date = '2026-01-01T00:00:00Z';
const project: ProjectDetail = {
  hash: 'paper', name: 'Paper', entryFile: 'main.tex', owner: 'owner', role: 'owner', canWrite: true, canManage: true,
  memberCount: 1, createdAt: date, updatedAt: date, latestCompile: null
};
const member: ProjectMember = { id: 'local-id', username: 'account-opaque', displayName: 'Jamie Chen', role: 'editor', addedAt: date };
const existing: ShareCandidate = { id: 'subject-already-added', name: 'Jamie Chen', email: 'existing@example.test', isMember: true };
const candidate: ShareCandidate = { id: 'subject-to-add', name: 'Jamie Chen', email: 'new@example.test', isMember: false };
const another: ShareCandidate = { id: 'subject-another', name: 'Alex Lee', email: 'alex@example.test', isMember: false };

type Page = Awaited<ReturnType<ApiClient['listShareCandidates']>>;
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function setup() {
  const api = new ApiClient('https://overroot.example.test');
  const listMembers = vi.spyOn(api, 'listMembers').mockResolvedValue({ members: [member] });
  const listPeople = vi.spyOn(api, 'listShareCandidates').mockResolvedValue({ people: [existing, candidate], nextAfter: null });
  const view = (open = true, current = project) => <ShareDialog open={open} onClose={() => {}} api={api} project={current}/>;
  return { api, listMembers, listPeople, view };
}

it('distinguishes people with the same name by email, disables members, and adds by subject', async () => {
  const { api, listMembers, view } = setup();
  const pending = deferred<{ member: ProjectMember }>();
  const add = vi.spyOn(api, 'addMember').mockReturnValueOnce(pending.promise).mockResolvedValue({ member });
  render(view());

  const available = await screen.findByRole('radio', { name: /Jamie Chen.*new@example\.test/ });
  const group = screen.getByRole('group', { name: 'Add people' });
  expect(within(group).getByRole('radio', { name: /Jamie Chen.*existing@example\.test.*Member/ })).toBeDisabled();
  expect(group).not.toHaveTextContent(/subject-|account-opaque/);
  expect(within(screen.getByRole('group', { name: 'Project members' })).getByText(member.displayName)).toBeInTheDocument();
  expect(screen.queryByText(member.username)).not.toBeInTheDocument();
  const submit = screen.getByRole('button', { name: 'Add' });
  expect(submit).toBeDisabled();

  fireEvent.click(available);
  expect(available).toBeChecked();
  fireEvent.change(screen.getByLabelText('Access'), { target: { value: 'viewer' } });
  fireEvent.click(submit);
  expect(submit).toBeDisabled();
  fireEvent.submit(submit.closest('form')!);
  expect(add).toHaveBeenCalledExactlyOnceWith(project.hash, candidate.id, 'viewer');

  await act(async () => { pending.reject(new Error('POST unavailable')); });
  expect(screen.getByRole('alert')).toHaveTextContent('Could not add this person.');
  expect(available).toBeChecked();
  expect(submit).toBeEnabled();
  await act(async () => { fireEvent.click(submit); });
  expect(add).toHaveBeenCalledTimes(2);
  expect(listMembers).toHaveBeenCalledTimes(2);
  expect(available).not.toBeChecked();
  expect(available).toBeDisabled();
  expect(submit).toBeDisabled();
});

it('shows loading, retries an initial failure, and reports an empty directory', async () => {
  const { view, listPeople } = setup();
  const pending = deferred<Page>();
  listPeople.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ people: [], nextAfter: null });
  render(view());
  expect(screen.getByText('Loading people')).toBeInTheDocument();
  expect(screen.queryByText('No people to add.')).not.toBeInTheDocument();

  await act(async () => { pending.reject(new Error('GET unavailable')); });
  expect(screen.getByRole('alert')).toHaveTextContent('Could not load people.');
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByText('No people to add.')).toBeInTheDocument();
  expect(listPeople.mock.calls).toEqual([[project.hash, undefined], [project.hash, undefined]]);
});

it('retries the same cursor, appends in server order, and preserves selection', async () => {
  const { view, listPeople } = setup();
  const cursor = 'opaque-next';
  listPeople.mockResolvedValueOnce({ people: [candidate], nextAfter: cursor })
    .mockRejectedValueOnce(new Error('Page unavailable'))
    .mockResolvedValueOnce({ people: [another], nextAfter: null });
  render(view());
  const selected = await screen.findByRole('radio', { name: /new@example\.test/ });
  fireEvent.click(selected);
  fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not load people.');
  expect(selected).toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  const appended = await screen.findByRole('radio', { name: /alex@example\.test/ });

  expect(listPeople.mock.calls).toEqual([[project.hash, undefined], [project.hash, cursor], [project.hash, cursor]]);
  expect(screen.getAllByRole('radio')).toEqual([selected, appended]);
  expect(selected).toBeChecked();
  expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
});

it('ignores late candidate pages after closing or changing projects', async () => {
  const { view, listPeople } = setup();
  const firstOpen = deferred<Page>();
  const nextPage = deferred<Page>();
  listPeople.mockReturnValueOnce(firstOpen.promise)
    .mockResolvedValueOnce({ people: [candidate], nextAfter: candidate.id })
    .mockReturnValueOnce(nextPage.promise)
    .mockResolvedValueOnce({ people: [another], nextAfter: null });
  const { rerender } = render(view());
  rerender(view(false));
  rerender(view());
  fireEvent.click(await screen.findByRole('radio', { name: /new@example\.test/ }));
  await act(async () => { firstOpen.resolve({ people: [existing], nextAfter: null }); });
  expect(screen.queryByRole('radio', { name: /existing@example\.test/ })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
  rerender(view(true, { ...project, hash: 'other-paper' }));
  expect(await screen.findByRole('radio', { name: /alex@example\.test/ })).not.toBeChecked();
  await act(async () => { nextPage.resolve({ people: [existing], nextAfter: null }); });

  expect(listPeople).toHaveBeenLastCalledWith('other-paper', undefined);
  expect(screen.getAllByRole('radio')).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled();
});

it('keeps existing access controls on local member IDs and refreshes picker flags after removal', async () => {
  const { api, view, listMembers, listPeople } = setup();
  listMembers.mockResolvedValueOnce({ members: [member] })
    .mockResolvedValueOnce({ members: [{ ...member, role: 'viewer' }] })
    .mockResolvedValueOnce({ members: [] });
  listPeople.mockResolvedValueOnce({ people: [existing, candidate], nextAfter: null })
    .mockResolvedValueOnce({ people: [{ ...existing, isMember: false }, candidate], nextAfter: null });
  const update = vi.spyOn(api, 'updateMember').mockResolvedValue({ ok: true });
  const remove = vi.spyOn(api, 'removeMember').mockResolvedValue(undefined);
  const confirmRemoval = vi.spyOn(window, 'confirm').mockReturnValue(true);
  render(view());

  const access = await screen.findByLabelText('Access for Jamie Chen');
  await act(async () => { fireEvent.change(access, { target: { value: 'viewer' } }); });
  expect(update).toHaveBeenCalledExactlyOnceWith(project.hash, member.id, 'viewer');
  expect(access).toHaveValue('viewer');
  expect(listPeople).toHaveBeenCalledTimes(1);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Remove Jamie Chen' })); });
  expect(confirmRemoval).toHaveBeenCalledWith('Remove Jamie Chen from this project?');
  expect(remove).toHaveBeenCalledExactlyOnceWith(project.hash, member.id);
  expect(screen.queryByLabelText('Access for Jamie Chen')).not.toBeInTheDocument();
  expect(screen.getByRole('radio', { name: /existing@example\.test/ })).toBeEnabled();
});

it('does not request the directory without manage access', async () => {
  const { view, listPeople } = setup();
  render(view(true, { ...project, role: 'viewer', canManage: false, canWrite: false }));
  expect(await screen.findByText(member.displayName)).toBeInTheDocument();
  expect(listPeople).not.toHaveBeenCalled();
  expect(screen.queryByRole('group', { name: 'Add people' })).not.toBeInTheDocument();
  expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
});
