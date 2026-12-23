import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { Button, Dialog } from '../components/index.js';
import { useGameStore, useSelector } from '../sim/hooks.js';
import {
  deleteSave,
  listSaves,
  normalizeSlotName,
  saveErrorText,
  STORE_UNAVAILABLE_TEXT,
  type SaveMeta,
} from '../sim/saves.js';
import { downloadText } from '../util/download.js';
import { saveListNotices } from './formState.js';
import { useRecoveryExport } from './useRecoveryExport.js';

export function SaveLoadDialog(props: { open: boolean; onClose: () => void }): ReactElement {
  const store = useGameStore();
  const tick = useSelector((v) => v.tick);
  const seed = useSelector((v) => v.seed);
  const gameId = useSelector((v) => v.gameId);
  const poisoned = useSelector((v) => v.poisoned);
  const recovery = useRecoveryExport();
  const [slot, setSlot] = useState('quicksave');
  const [message, setMessage] = useState<{ tone: 'pos' | 'neg'; text: string } | null>(null);
  const [saves, setSaves] = useState<SaveMeta[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // A ref as well as state: a second click can arrive before the buttons re-render.
  const running = useRef(false);
  /** Changes whenever the dialog opens or closes, so a late result is not shown or acted on. */
  const session = useRef(0);
  const fileInput = useRef<HTMLInputElement>(null);
  // Hashing the whole state is costly: once per opening, not on every render.
  const hashed = useMemo(
    () =>
      props.open && poisoned === null
        ? { tick: store.getView().tick, value: store.stateHash() }
        : null,
    [store, props.open, poisoned, gameId],
  );

  const fail = (text: string): void => {
    setMessage({ tone: 'neg', text });
  };
  const refresh = async (): Promise<void> => {
    if (store.storage === null) return;
    try {
      setSaves(await listSaves(store.storage));
      setProblem((await store.storage.problem?.()) ?? null);
    } catch (error) {
      setSaves([]);
      setProblem(saveErrorText(error));
    }
  };
  useEffect(() => {
    session.current += 1;
    if (!props.open) return;
    setMessage(null);
    void refresh();
  }, [props.open]);

  /** Runs one storage action at a time. `current()` is false once the dialog has been closed. */
  const exclusive = (task: (current: () => boolean) => Promise<void>): void => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setMessage(null);
    const opened = session.current;
    const current = (): boolean => session.current === opened;
    void task(current)
      .catch((error: unknown) => {
        if (current()) fail(saveErrorText(error));
      })
      .finally(() => {
        running.current = false;
        setBusy(false);
      });
  };

  const save = (): void => {
    const name = normalizeSlotName(slot);
    if (name === null) {
      fail('Enter a slot name of 1 to 32 characters.');
      return;
    }
    exclusive(async (current) => {
      const game = store.getView().gameId;
      const meta = await store.saveSlot(name, Date.now());
      await refresh();
      // The save is good either way, but it is not news about a game started since.
      if (current() && store.getView().gameId === game) {
        setMessage({
          tone: 'pos',
          text: `Saved "${name}" at day ${String(meta.tick)} (hash ${meta.hash}).`,
        });
      }
    });
  };

  const load = (name: string): void => {
    exclusive(async (current) => {
      const result = await store.loadSlot(name);
      if (!current()) return;
      if (result.ok) props.onClose();
      else fail(result.message);
    });
  };

  const remove = (name: string): void => {
    exclusive(async () => {
      if (store.storage !== null) await deleteSave(store.storage, name);
      await refresh();
    });
  };

  const exportFile = (): void => {
    const name = `nepo-seed${String(seed)}-day${String(tick)}.json`;
    const text = store.serialize();
    if (text === null) recovery.run(`nepo-seed${String(seed)}-last-good.json`);
    else downloadText(name, text);
  };

  const importFile = (file: File): void => {
    exclusive(async (current) => {
      const game = store.getView().gameId;
      const text = await file.text();
      if (!current() || store.getView().gameId !== game) return;
      const result = store.loadFromText(text);
      if (result.ok) props.onClose();
      else fail(result.message);
    });
  };

  const notices = saveListNotices({
    problem,
    message: message?.text ?? null,
    count: saves.length,
  });

  return (
    <Dialog open={props.open} onClose={props.onClose} title="Save / load" width={600}>
      <div className="form">
        <label className="form-label" htmlFor="save-slot">
          Save current game as
        </label>
        <div className="form-row">
          <input
            id="save-slot"
            className="field"
            value={slot}
            maxLength={32}
            onChange={(e) => {
              setSlot(e.target.value);
            }}
          />
          <Button variant="primary" onClick={save} disabled={busy || poisoned !== null}>
            Save
          </Button>
        </div>
      </div>

      <dl className="kv kv-tight">
        <dt>Seed</dt>
        <dd className="num">{seed}</dd>
        <dt>Day</dt>
        <dd className="num">{tick}</dd>
        <dt>State hash{hashed === null ? '' : ` at day ${String(hashed.tick)}`}</dt>
        <dd className="num">{hashed?.value ?? '—'}</dd>
      </dl>

      {message !== null && (
        <p className={`form-status ${message.tone}`} role="status">
          {message.text}
        </p>
      )}

      <h3 className="subhead">Saved games</h3>
      {store.storage === null && <p className="note">{STORE_UNAVAILABLE_TEXT}</p>}
      {notices.problem !== null && (
        <p className="form-status neg" role="alert">
          {notices.problem}
        </p>
      )}
      {store.storage !== null && notices.empty && <p className="note">No saved games yet.</p>}
      <ul className="save-list">
        {saves.map((s) => (
          <li key={s.slot}>
            <div className="save-main">
              <strong>{s.slot}</strong>
              <span className="muted">
                {s.company} &middot; seed {s.seed} &middot; day {s.tick} &middot;{' '}
                {s.savedAtMs > 0 ? new Date(s.savedAtMs).toLocaleString() : 'unknown time'} &middot;{' '}
                {Math.round(s.bytes / 1024)} KB
              </span>
            </div>
            <div className="save-actions">
              <Button
                size="sm"
                disabled={busy}
                onClick={() => {
                  load(s.slot);
                }}
              >
                Load
              </Button>
              <Button
                size="sm"
                variant="danger"
                disabled={busy}
                onClick={() => {
                  remove(s.slot);
                }}
              >
                Delete
              </Button>
            </div>
          </li>
        ))}
      </ul>

      <h3 className="subhead">File</h3>
      {recovery.status !== '' && (
        <p className="form-status muted" role="status">
          {recovery.status}
        </p>
      )}
      <div className="form-row">
        <Button onClick={exportFile} disabled={recovery.busy}>
          Export snapshot
        </Button>
        <Button
          disabled={busy}
          onClick={() => {
            fileInput.current?.click();
          }}
        >
          Import snapshot&hellip;
        </Button>
        <input
          ref={fileInput}
          type="file"
          accept="application/json,.json"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file !== undefined) importFile(file);
            e.target.value = '';
          }}
        />
      </div>
    </Dialog>
  );
}
