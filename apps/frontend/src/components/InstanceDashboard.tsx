'use client';

import type React from 'react';
import { useEffect, useId, useRef, useState } from 'react';
import { stackarrFetch } from './clientApi';
import styles from './InstanceDashboard.module.css';
import { icons } from './icons';

type Ownership = 'managed' | 'external' | 'native';
type Definition = { id: string; displayName: string };
type Draft = {
  schemaVersion: 1;
  id: string;
  definitionId: string;
  displayName: string;
  ownership: Ownership;
  state: 'draft';
  createdAt: string;
  updatedAt: string;
};
type Page<T> = { schemaVersion: 1; items: T[]; nextCursor: string | null };
type Mutation<T> = T & { audit: { id: string; status: 'recorded' | 'degraded' } };

const ownershipCopy: Record<Ownership, string> = {
  managed: 'Managed draft',
  external: 'External draft',
  native: 'Native draft'
};

function apiError(body: unknown, fallback: string) {
  if (body && typeof body === 'object') {
    const error = (body as { error?: unknown; message?: unknown }).error;
    if (error && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string')
      return (error as { message: string }).message;
    if (typeof (body as { message?: unknown }).message === 'string') return (body as { message: string }).message;
  }
  return fallback;
}

async function request(url: string, init: RequestInit | undefined, fallback: string): Promise<unknown> {
  const response = await stackarrFetch(url, { cache: 'no-store', ...init });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new Error(apiError(body, fallback));
  return body;
}

function isDraft(value: unknown): value is Draft {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<Draft>;
  return (
    item.schemaVersion === 1 &&
    typeof item.id === 'string' &&
    typeof item.definitionId === 'string' &&
    typeof item.displayName === 'string' &&
    ['managed', 'external', 'native'].includes(item.ownership ?? '') &&
    item.state === 'draft' &&
    typeof item.createdAt === 'string' &&
    typeof item.updatedAt === 'string'
  );
}
function isPage<T>(value: unknown, itemCheck: (item: unknown) => item is T): value is Page<T> {
  if (!value || typeof value !== 'object') return false;
  const page = value as Partial<Page<T>>;
  return (
    page.schemaVersion === 1 &&
    Array.isArray(page.items) &&
    page.items.every(itemCheck) &&
    (page.nextCursor === null || typeof page.nextCursor === 'string')
  );
}
function isDefinition(value: unknown): value is Definition {
  return (
    !!value &&
    typeof value === 'object' &&
    typeof (value as Definition).id === 'string' &&
    typeof (value as Definition).displayName === 'string'
  );
}
function verifiedMutation<T>(value: unknown, check: (item: unknown) => item is T, fallback: string): Mutation<T> {
  if (!check(value) || !value || typeof value !== 'object') throw new Error(fallback);
  const audit = (value as { audit?: unknown }).audit;
  if (
    !audit ||
    typeof audit !== 'object' ||
    typeof (audit as { id?: unknown }).id !== 'string' ||
    !['recorded', 'degraded'].includes((audit as { status?: string }).status ?? '')
  )
    throw new Error(fallback);
  return value as Mutation<T>;
}

export async function loadDraftPage(cursor?: string) {
  const url = cursor
    ? `/api/v1/instances?limit=100&cursor=${encodeURIComponent(cursor)}`
    : '/api/v1/instances?limit=100';
  const body = await request(url, undefined, 'Could not load draft instances.');
  if (!isPage(body, isDraft)) throw new Error('Unexpected draft instance list response.');
  return body;
}
export async function loadDefinitions() {
  const body = await request('/api/v1/app-definitions', undefined, 'Could not load app definitions.');
  if (
    !body ||
    typeof body !== 'object' ||
    (body as { schemaVersion?: unknown }).schemaVersion !== 1 ||
    !Array.isArray((body as { items?: unknown }).items) ||
    !(body as { items: unknown[] }).items.every(isDefinition)
  )
    throw new Error('Unexpected app definitions response.');
  return (body as { items: Definition[] }).items;
}
export async function createDraft(input: { definitionId: string; displayName: string; ownership: Ownership }) {
  const body = await request(
    '/api/v1/instances',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input)
    },
    'Could not create draft.'
  );
  return verifiedMutation(body, isDraft, 'Draft creation response could not be verified. Refresh before trying again.');
}
export async function renameDraft(id: string, displayName: string) {
  const body = await request(
    `/api/v1/instances/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ displayName })
    },
    'Could not rename draft.'
  );
  const result = verifiedMutation(body, isDraft, 'Rename response could not be verified. Refresh before trying again.');
  if (result.id !== id) throw new Error('Rename returned a different instance. Refresh before trying again.');
  return result;
}
export async function removeDraft(id: string) {
  const body = await request(
    `/api/v1/instances/${encodeURIComponent(id)}`,
    {
      method: 'DELETE',
      headers: { 'x-stackarr-confirm': 'true' }
    },
    'Could not remove draft.'
  );
  const result = verifiedMutation(
    body,
    (value): value is { id: string } =>
      !!value && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'string',
    'Removal response could not be verified. Refresh before trying again.'
  );
  if (result.id !== id) throw new Error('Removal returned a different instance. Refresh before trying again.');
  return result;
}

export function InstanceDashboard() {
  const [definitions, setDefinitions] = useState<Definition[]>([]);
  const [instances, setInstances] = useState<Draft[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined]);
  const [pageIndex, setPageIndex] = useState(0);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [message, setMessage] = useState('');
  const [notice, setNotice] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [selected, setSelected] = useState<Draft | null>(null);
  const loadSequence = useRef(0);

  async function load(cursor?: string, index = 0) {
    const sequence = ++loadSequence.current;
    setState('loading');
    setMessage('');
    try {
      const [page, catalog] = await Promise.all([loadDraftPage(cursor), loadDefinitions()]);
      if (sequence !== loadSequence.current) return;
      setInstances(page.items);
      setNextCursor(page.nextCursor);
      setDefinitions(catalog);
      setPageIndex(index);
      setState('ready');
    } catch (error) {
      if (sequence !== loadSequence.current) return;
      setState('error');
      setMessage(error instanceof Error ? error.message : 'Could not load drafts.');
    }
  }
  useEffect(() => {
    void load();
    return () => {
      loadSequence.current++;
    };
  }, []);

  async function afterMutation(audit: Mutation<unknown>['audit']) {
    setNotice(
      audit.status === 'degraded'
        ? 'Draft saved, but its activity record could not be verified. Do not retry this change; refresh to check the draft.'
        : 'Draft metadata saved. No app was installed or changed.'
    );
    setCursors([undefined]);
    setPageIndex(0);
    await load();
  }

  return (
    <section className={styles.page} aria-labelledby="instances-heading">
      <div className={styles.intro}>
        <div>
          <span className={styles.eyebrow}>BETA · METADATA ONLY</span>
          <h2 id="instances-heading">Draft app instances</h2>
          <p>Organize named app drafts separately from installed apps.</p>
        </div>
        <button
          className={styles.primary}
          type="button"
          disabled={state !== 'ready' || definitions.length === 0}
          onClick={() => setCreateOpen(true)}
        >
          + Add draft
        </button>
      </div>
      <aside className={styles.betaNote}>
        <icons.stack aria-hidden="true" size={17} />
        <p>
          <strong>Records only.</strong> These drafts do not install, connect, configure, start, or report the health of
          apps. Use Apps for existing services.
        </p>
      </aside>
      {notice && (
        <p className={styles.notice} role="status">
          {notice}
        </p>
      )}
      {state === 'loading' && (
        <div className={styles.loading} role="status">
          Loading drafts…
        </div>
      )}
      {state === 'error' && (
        <div className={styles.error} role="alert">
          <strong>Drafts are unavailable</strong>
          <p>{message}</p>
          <button type="button" onClick={() => void load(cursors[pageIndex], pageIndex)}>
            Try again
          </button>
        </div>
      )}
      {state === 'ready' && instances.length === 0 && (
        <div className={styles.empty}>
          <icons.stack aria-hidden="true" size={30} />
          <h3>No drafts on this page</h3>
          <p>Create a metadata record for a canonical app definition. This does not add it to your running stack.</p>
          {pageIndex === 0 && (
            <button type="button" disabled={definitions.length === 0} onClick={() => setCreateOpen(true)}>
              Add your first draft
            </button>
          )}
        </div>
      )}
      {state === 'ready' && instances.length > 0 && (
        <div className={styles.list}>
          {instances.map((instance) => (
            <button className={styles.card} key={instance.id} type="button" onClick={() => setSelected(instance)}>
              <span className={styles.glyph} aria-hidden="true">
                {initials(instance.displayName)}
              </span>
              <span className={styles.cardCopy}>
                <strong>{instance.displayName}</strong>
                <span>
                  {definitions.find((item) => item.id === instance.definitionId)?.displayName ?? instance.definitionId}
                </span>
              </span>
              <span className={styles.badge}>{ownershipCopy[instance.ownership]}</span>
              <icons.chevronDown aria-hidden="true" size={15} />
            </button>
          ))}
        </div>
      )}
      {state === 'ready' && (pageIndex > 0 || nextCursor) && (
        <div className={styles.pagination}>
          <button
            type="button"
            disabled={pageIndex === 0}
            onClick={() => void load(cursors[pageIndex - 1], pageIndex - 1)}
          >
            Previous
          </button>
          <span>Page {pageIndex + 1}</span>
          <button
            type="button"
            disabled={!nextCursor}
            onClick={() => {
              if (!nextCursor) return;
              const next = pageIndex + 1;
              setCursors((current) => [...current.slice(0, next), nextCursor]);
              void load(nextCursor, next);
            }}
          >
            Next
          </button>
        </div>
      )}
      {createOpen && (
        <CreateDialog
          definitions={definitions}
          onClose={() => setCreateOpen(false)}
          onCreate={async (input) => {
            const result = await createDraft(input);
            setCreateOpen(false);
            await afterMutation(result.audit);
          }}
        />
      )}
      {selected && (
        <DetailsDialog
          key={selected.id}
          instance={selected}
          definition={
            definitions.find((item) => item.id === selected.definitionId)?.displayName ?? selected.definitionId
          }
          onClose={() => setSelected(null)}
          onRename={async (name) => {
            const result = await renameDraft(selected.id, name);
            setSelected(result);
            await afterMutation(result.audit);
          }}
          onRemove={async () => {
            const result = await removeDraft(selected.id);
            setSelected(null);
            await afterMutation(result.audit);
          }}
        />
      )}
    </section>
  );
}

function CreateDialog({
  definitions,
  onClose,
  onCreate
}: {
  definitions: Definition[];
  onClose: () => void;
  onCreate: (input: { definitionId: string; displayName: string; ownership: Ownership }) => Promise<void>;
}) {
  const definitionId = useId();
  const nameId = useId();
  const [definition, setDefinition] = useState(definitions[0]?.id ?? '');
  const [name, setName] = useState('');
  const [ownership, setOwnership] = useState<Ownership>('managed');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!definition || !name.trim()) {
      setError('Choose an app and enter a name.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await onCreate({ definitionId: definition, displayName: name.trim(), ownership });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not create draft. Refresh before trying again.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title="Add app draft" onClose={onClose}>
      <form className={styles.form} onSubmit={submit}>
        <p>This creates metadata only. It does not install or configure an app.</p>
        <label htmlFor={definitionId}>
          App definition
          <select id={definitionId} value={definition} onChange={(event) => setDefinition(event.target.value)}>
            {definitions.map((item) => (
              <option key={item.id} value={item.id}>
                {item.displayName}
              </option>
            ))}
          </select>
        </label>
        <label htmlFor={nameId}>
          Draft name
          <input
            id={nameId}
            maxLength={128}
            autoFocus
            value={name}
            placeholder="For example, Movies"
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <fieldset>
          <legend>Ownership (metadata only)</legend>
          {(Object.keys(ownershipCopy) as Ownership[]).map((value) => (
            <label className={styles.radio} key={value}>
              <input type="radio" name="ownership" checked={ownership === value} onChange={() => setOwnership(value)} />
              {ownershipCopy[value]}
            </label>
          ))}
        </fieldset>
        {error && (
          <p className={styles.formError} role="alert">
            {error}
          </p>
        )}
        <div className={styles.actions}>
          <button type="button" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button className={styles.primary} disabled={busy} type="submit">
            {busy ? 'Adding…' : 'Add draft'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function DetailsDialog({
  instance,
  definition,
  onClose,
  onRename,
  onRemove
}: {
  instance: Draft;
  definition: string;
  onClose: () => void;
  onRename: (name: string) => Promise<void>;
  onRemove: () => Promise<void>;
}) {
  const inputId = useId();
  const [name, setName] = useState(instance.displayName);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState('');
  async function act(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Change failed. Refresh before trying again.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title={instance.displayName} onClose={onClose}>
      <div className={styles.details}>
        <dl>
          <div>
            <dt>Definition</dt>
            <dd>{definition}</dd>
          </div>
          <div>
            <dt>Ownership</dt>
            <dd>{ownershipCopy[instance.ownership]}</dd>
          </div>
          <div>
            <dt>State</dt>
            <dd>Draft metadata only</dd>
          </div>
          <div>
            <dt>Instance ID</dt>
            <dd className={styles.id}>{instance.id}</dd>
          </div>
          <div>
            <dt>Created</dt>
            <dd>{formatDate(instance.createdAt)}</dd>
          </div>
          <div>
            <dt>Updated</dt>
            <dd>{formatDate(instance.updatedAt)}</dd>
          </div>
        </dl>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!name.trim()) {
              setError('Name cannot be empty.');
              return;
            }
            void act(() => onRename(name.trim()));
          }}
        >
          <label htmlFor={inputId}>
            Draft name
            <input id={inputId} maxLength={128} value={name} onChange={(event) => setName(event.target.value)} />
          </label>
          <p>Renaming this draft does not rename or change any running app.</p>
          <div className={styles.actions}>
            <button type="submit" disabled={busy || name.trim() === instance.displayName}>
              {busy ? 'Saving…' : 'Save name'}
            </button>
          </div>
        </form>
        <div className={styles.removal}>
          <strong>Remove draft</strong>
          <p>
            This deletes only this metadata record, not an app or its files. Connected drafts must be disconnected
            separately before removal.
          </p>
          {!confirm ? (
            <button type="button" disabled={busy} onClick={() => setConfirm(true)}>
              Remove draft…
            </button>
          ) : (
            <div>
              <p>
                Remove <strong>{instance.displayName}</strong>?
              </p>
              <div className={styles.actions}>
                <button type="button" disabled={busy} onClick={() => setConfirm(false)}>
                  Cancel
                </button>
                <button className={styles.danger} type="button" disabled={busy} onClick={() => void act(onRemove)}>
                  {busy ? 'Removing…' : 'Confirm removal'}
                </button>
              </div>
            </div>
          )}
        </div>
        {error && (
          <p className={styles.formError} role="alert">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}
function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', escape);
    return () => {
      window.removeEventListener('keydown', escape);
      previous?.focus();
    };
  }, [onClose]);
  return (
    <div
      className={styles.backdrop}
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section className={styles.dialog} role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <header>
          <h2 id={titleId}>{title}</h2>
          <button ref={closeRef} className={styles.close} type="button" aria-label="Close dialog" onClick={onClose}>
            ×
          </button>
        </header>
        {children}
      </section>
    </div>
  );
}
function initials(name: string) {
  return (
    name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((word) => word[0])
      .join('')
      .toUpperCase() || 'A'
  );
}
function formatDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? 'Unknown'
    : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}
