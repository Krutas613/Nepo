import { useMemo, type ReactElement } from 'react';
import { Button, LineChart, Money, Panel, Stat } from '../components/index.js';
import { formatDate, formatMoneyCompact } from '../format/index.js';
import { calendarFromTick } from '@nepo/sim/engine';
import { useSelector } from '../sim/hooks.js';
import type { GameView } from '../sim/store.js';
import { usePlayerCash, usePlayerReports } from '../sim/queries-hooks.js';
import { latestReport, liveReport } from '../sim/queries.js';
import { playerCompanyId } from '../sim/selectors.js';
import {
  advisories,
  playerDebt,
  playerFacilityIds,
  playerLoans,
  playerStoreIds,
  runwayDays,
  type Advisory,
} from '../sim/ops.js';
import { RenameCompanyForm } from './RenameCompanyForm.js';

const selectMtdNet = (v: GameView): number | null =>
  liveReport(v.world.state, playerCompanyId(v.world.state))?.income.netIncome ?? null;

function Advisories(): ReactElement {
  const items = useSelector<Advisory[]>(
    (v) => advisories(v.world.scenario.content, v.world.state, playerCompanyId(v.world.state)),
    (a, b) => a.length === b.length && a.every((x, i) => x.text === b[i]?.text),
  );
  if (items.length === 0) return <p className="note">Nothing needs you right now.</p>;
  return (
    <ul className="advice">
      {items.map((a) => (
        <li key={a.key + a.text} className={`advice-${a.tone}`}>
          <span>{a.text}</span>
          <Button
            size="sm"
            onClick={() => {
              window.location.hash = `/${a.view}`;
            }}
          >
            Open {a.view}
          </Button>
        </li>
      ))}
    </ul>
  );
}

function Operations(): ReactElement {
  useSelector((v) => v.version);
  const state = useSelector((v) => v.world.state);
  const player = playerCompanyId(state);
  const facilities = playerFacilityIds(state, player);
  const stores = playerStoreIds(state, player);
  const building = (status: string | undefined): boolean => status === 'under_construction';
  const fb = facilities.filter((id) => building(state.manufacturing.facilities[id]?.status)).length;
  const sb = stores.filter((id) => building(state.retail.stores[id]?.status)).length;
  const count = (total: number, under: number): string =>
    under === 0 ? String(total) : `${String(total)} (${String(under)} building)`;
  return (
    <dl className="kv">
      <dt>Factories</dt>
      <dd className="num">{count(facilities.length, fb)}</dd>
      <dt>Stores</dt>
      <dd className="num">{count(stores.length, sb)}</dd>
      <dt>Open loans</dt>
      <dd className="num">
        {playerLoans(state, player).filter((l) => l.status !== 'closed').length}
      </dd>
      <dt>Loan debt</dt>
      <dd>
        <Money value={playerDebt(state, player)} />
      </dd>
    </dl>
  );
}

function CashPosition(): ReactElement {
  useSelector((v) => v.version);
  const world = useSelector((v) => v.world);
  const series = useSelector((v) => v.cashSeries);
  const player = playerCompanyId(world.state);
  const runway = runwayDays(world.scenario.content, world.state, player);
  const last = series[series.length - 1];
  const past = series[Math.max(0, series.length - 31)];
  const report = liveReport(world.state, player);
  return (
    <dl className="kv">
      <dt>Cash runway</dt>
      <dd className="num">{runway === null ? 'No fixed costs yet' : `${String(runway)} days`}</dd>
      <dt>Cash change, last 30 days</dt>
      <dd>
        {last === undefined || past === undefined ? (
          '—'
        ) : (
          <Money value={last.value - past.value} tintPositive />
        )}
      </dd>
      <dt>Operating cash flow, month to date</dt>
      <dd>{report === null ? '—' : <Money value={report.cashFlow.operating} tintPositive />}</dd>
      <dt className="note-row">Runway is how long cash pays daily site costs with no sales.</dt>
    </dl>
  );
}

export function Overview(): ReactElement {
  const cash = usePlayerCash();
  const mtdNet = useSelector(selectMtdNet);
  const equity = useSelector(
    (v) => liveReport(v.world.state, playerCompanyId(v.world.state))?.balance.equity ?? null,
  );
  const { reports } = usePlayerReports();
  const lastMonth = latestReport(reports, 'month');
  const series = useSelector((v) => v.cashSeries);
  const epoch = useSelector((v) => v.world.state.epochYear);
  const seed = useSelector((v) => v.seed);
  const gameId = useSelector((v) => v.gameId);
  const tick = useSelector((v) => v.tick);
  const points = useMemo(() => series.map((p) => ({ x: p.tick, y: p.value })), [series]);

  return (
    <div className="view">
      <div className="stat-grid">
        <Stat label="Cash" value={cash === null ? '—' : <Money value={cash} />} />
        <Stat
          label="Net income, month to date"
          value={mtdNet === null ? '—' : <Money value={mtdNet} tintPositive />}
          hint="Live, from the open month"
        />
        <Stat
          label="Net income, last closed month"
          value={
            lastMonth === null ? '—' : <Money value={lastMonth.income.netIncome} tintPositive />
          }
          hint={
            lastMonth === null
              ? 'No month closed yet'
              : `Y${String(lastMonth.year)} M${String(lastMonth.month).padStart(2, '0')}`
          }
        />
        <Stat
          label="Equity"
          value={equity === null ? '—' : <Money value={equity} />}
          hint="Includes current earnings"
        />
      </div>

      <div className="grid-2">
        <Panel title="Cash balance">
          <LineChart
            aria-label="Cash balance over time"
            points={points}
            formatY={formatMoneyCompact}
            formatX={(x) => formatDate(calendarFromTick(Math.max(0, Math.round(x)), epoch))}
          />
        </Panel>
        <Panel title="Needs attention">
          <Advisories />
        </Panel>
      </div>

      <div className="grid-2">
        <Panel title="Operations">
          <Operations />
        </Panel>
        <Panel title="Cash position">
          <CashPosition />
        </Panel>
      </div>

      <div className="grid-2">
        <Panel title="Company">
          <RenameCompanyForm key={gameId} />
        </Panel>
        <Panel title="Run">
          <dl className="kv">
            <dt>Seed</dt>
            <dd className="num">{seed}</dd>
            <dt>Day</dt>
            <dd className="num">{tick}</dd>
            <dt>Closed reports</dt>
            <dd className="num">{reports.length}</dd>
          </dl>
        </Panel>
      </div>
    </div>
  );
}
