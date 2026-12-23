import { useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { Button, Money } from '../components/index.js';
import { formatDate } from '../format/index.js';
import { useGameStore, useSelector } from '../sim/hooks.js';
import { useCalendar, usePlayerCash, usePlayerName } from '../sim/queries-hooks.js';
import { downloadText } from '../util/download.js';
import { useRecoveryExport } from './useRecoveryExport.js';
import { Bank } from './Bank.js';
import { Events } from './Events.js';
import { Factories } from './Factories.js';
import { Market } from './Market.js';
import { Stores } from './Stores.js';
import { Ledger } from './Ledger.js';
import { NewGameDialog } from './NewGameDialog.js';
import { Overview } from './Overview.js';
import { SaveLoadDialog } from './SaveLoadDialog.js';
import { Statements } from './Statements.js';
import { TimeControls } from './TimeControls.js';

export type ViewId =
  'overview' | 'statements' | 'ledger' | 'factories' | 'stores' | 'market' | 'bank' | 'events';

const NAV: { group: string; items: { view: ViewId; label: string }[] }[] = [
  { group: 'Empire', items: [{ view: 'overview', label: 'Overview' }] },
  {
    group: 'Operations',
    items: [
      { view: 'factories', label: 'Factories' },
      { view: 'stores', label: 'Stores' },
      { view: 'market', label: 'Market' },
    ],
  },
  {
    group: 'Finance',
    items: [
      { view: 'bank', label: 'Bank' },
      { view: 'statements', label: 'Statements' },
      { view: 'ledger', label: 'Ledger' },
    ],
  },
  { group: 'System', items: [{ view: 'events', label: 'Event log' }] },
];

export const VIEW_IDS: readonly ViewId[] = NAV.flatMap((g) => g.items.map((i) => i.view));

export function viewFromHash(hash: string): ViewId {
  const id = hash.replace(/^#\/?/, '');
  return VIEW_IDS.find((v) => v === id) ?? 'overview';
}

const TITLES: Record<ViewId, string> = {
  overview: 'Overview',
  statements: 'Financial statements',
  ledger: 'Ledger',
  factories: 'Factories',
  stores: 'Stores',
  market: 'Market',
  bank: 'Bank',
  events: 'Event log',
};

function ViewBody({ view }: { view: ViewId }): ReactElement {
  switch (view) {
    case 'overview':
      return <Overview />;
    case 'statements':
      return <Statements />;
    case 'ledger':
      return <Ledger />;
    case 'factories':
      return <Factories />;
    case 'stores':
      return <Stores />;
    case 'market':
      return <Market />;
    case 'bank':
      return <Bank />;
    case 'events':
      return <Events />;
  }
}

function PoisonBanner(): ReactElement | null {
  const poisoned = useSelector((v) => v.poisoned);
  const store = useGameStore();
  const baseTick = useSelector((v) => v.recoveryBaseTick);
  const recovery = useRecoveryExport();
  if (poisoned === null) return null;
  return (
    <div className="banner banner-error" role="alert">
      <div>
        <strong>The simulation stopped.</strong> An invariant failed at day {poisoned.tick} (seed{' '}
        {poisoned.seed}, code <span className="num">{poisoned.code}</span>). Stepping is disabled.
        <div className="muted">{poisoned.message}</div>
        <div className="muted" role="status">
          {recovery.status}
        </div>
      </div>
      <Button
        disabled={recovery.busy}
        onClick={() => {
          recovery.run(`nepo-seed${String(poisoned.seed)}-last-good.json`);
        }}
      >
        Export last good snapshot
      </Button>
      <Button
        variant="ghost"
        onClick={() => {
          downloadText(
            `nepo-seed${String(poisoned.seed)}-day${String(baseTick)}.json`,
            store.recoveryBase().text,
          );
        }}
      >
        Export day {baseTick} (last new game, load or save)
      </Button>
    </div>
  );
}

function Header(props: { onSave: () => void; onNew: () => void }): ReactElement {
  const name = usePlayerName();
  const cash = usePlayerCash();
  const cal = useCalendar();
  return (
    <header className="app-header">
      <div className="brand">Nepo</div>
      <div className="hdr-company" title="Company">
        {name}
      </div>
      <div className="hdr-stat">
        <span className="hdr-label">Date</span>
        <span className="num">{formatDate(cal)}</span>
      </div>
      <div className="hdr-stat">
        <span className="hdr-label">Cash</span>
        {cash === null ? <span className="num">&mdash;</span> : <Money value={cash} />}
      </div>
      <div className="hdr-spacer" />
      <TimeControls />
      <div className="hdr-actions">
        <Button variant="ghost" onClick={props.onSave}>
          Save / Load
        </Button>
        <Button variant="ghost" onClick={props.onNew}>
          New game
        </Button>
      </div>
    </header>
  );
}

/** Whether the focused element uses Space itself, so the play/pause shortcut must leave it alone. */
export function ownsSpace(target: EventTarget | null): boolean {
  const element = target as Partial<Pick<Element, 'closest'>> | null;
  return (
    typeof element?.closest === 'function' &&
    element.closest('button, summary, [role="button"], [role="tab"], [role="row"][tabindex]') !==
      null
  );
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
}

export function Shell(): ReactElement {
  const store = useGameStore();
  const [view, setView] = useState<ViewId>(() =>
    viewFromHash(typeof window === 'undefined' ? '' : window.location.hash),
  );
  const [dialog, setDialog] = useState<'save' | 'new' | null>(null);

  useEffect(() => {
    const onHash = (): void => {
      setView(viewFromHash(typeof window === 'undefined' ? '' : window.location.hash));
    };
    window.addEventListener('hashchange', onHash);
    return () => {
      window.removeEventListener('hashchange', onHash);
    };
  }, []);

  useEffect(() => {
    document.title = `${TITLES[view]} · Nepo`;
  }, [view]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (isTypingTarget(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (document.querySelector('dialog[open]') !== null) return;
      if (e.key === ' ') {
        if (ownsSpace(e.target)) return;
        e.preventDefault();
        store.toggle();
      } else if (e.key === '.') {
        store.stepOnce();
      } else if (e.key === '1') store.setSpeed(1);
      else if (e.key === '2') store.setSpeed(5);
      else if (e.key === '3') store.setSpeed(30);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [store]);

  const navTo = (id: ViewId): void => {
    window.location.hash = `/${id}`;
  };

  const rejected = useSelector((v) => v.rejections.length);
  const gameId = useSelector((v) => v.gameId);

  const nav: ReactNode = NAV.map((g) => (
    <div key={g.group} className="nav-group">
      <div className="nav-heading">{g.group}</div>
      {g.items.map((item) => (
        <a
          key={item.view}
          href={`#/${item.view}`}
          className={item.view === view ? 'nav-item is-active' : 'nav-item'}
          aria-current={item.view === view ? 'page' : undefined}
          onClick={(e) => {
            e.preventDefault();
            navTo(item.view);
          }}
        >
          {item.label}
          {item.view === 'events' && rejected > 0 && (
            <span className="nav-badge" title={`${String(rejected)} rejected commands`}>
              {rejected}
            </span>
          )}
        </a>
      ))}
    </div>
  ));

  return (
    <div className="app">
      <Header
        onSave={() => {
          setDialog('save');
        }}
        onNew={() => {
          setDialog('new');
        }}
      />
      <nav className="app-nav" aria-label="Main">
        {nav}
      </nav>
      <main className="app-main">
        <PoisonBanner />
        {/* Keyed on the game, so no selection or filter carries over into another one. */}
        <ViewBody key={gameId} view={view} />
      </main>
      <SaveLoadDialog
        open={dialog === 'save'}
        onClose={() => {
          setDialog(null);
        }}
      />
      <NewGameDialog
        open={dialog === 'new'}
        onClose={() => {
          setDialog(null);
        }}
      />
    </div>
  );
}
