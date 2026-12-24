/** Headless sweep CLI. Owned by the `qa` agent. See ../README.md. */
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { parseHashEvery, parseSeeds, parseYears } from './cli-args.js';
import type { SeriesStats } from './metrics.js';
import { runSweep, type SweepResult } from './runner.js';
import { DEFAULT_SCENARIO_FILE, scenarioByName } from './scenarios.js';
import { HASHES_PATH, checkPinned, recordHashes, type RegressionFile } from './snapshots.js';

function table(rows: string[][]): string {
  const widths = (rows[0] ?? []).map((_, i) => Math.max(...rows.map((r) => (r[i] ?? '').length)));
  return rows
    .map((r) =>
      r
        .map((c, i) => c.padEnd(widths[i] ?? 0))
        .join('  ')
        .trimEnd(),
    )
    .join('\n');
}

function formatTable(res: SweepResult): string {
  return table([
    ['seed', 'ticks', 'final hash', 'cash', 'entries', 'reports', 'ms', 'viol'],
    ...res.results.map((r) => [
      String(r.seed),
      String(r.ticks),
      r.finalHash,
      String(r.metrics.totalCash),
      String(r.metrics.journalEntries),
      String(r.metrics.reports),
      r.durationMs.toFixed(0),
      String(r.violations.length),
    ]),
  ]);
}

const series = (s: SeriesStats, digits: number): string =>
  `${s.min.toFixed(digits)}/${s.max.toFixed(digits)}/${s.last.toFixed(digits)} vol=${s.volatility.toFixed(5)}`;

/** Metrics table plus one line per market/product series. Empty for worlds without an economy. */
function formatMetrics(res: SweepResult): string {
  const lines = [
    table([
      ['seed', 'util', 'units', 'units/day', 'max/day', 'cash min@tick', 'cash max', 'payback'],
      ...res.results.map((r) => {
        const m = r.metrics;
        const cash = Object.values(m.cash)[0];
        return [
          String(r.seed),
          m.utilisation === null ? '-' : m.utilisation.toFixed(3),
          String(m.unitsSold.total),
          m.unitsSold.perOperatingDay.toFixed(1),
          String(m.unitsSold.maxDay),
          cash === undefined ? '-' : `${cash.min}@${cash.minTick}`,
          cash === undefined ? '-' : String(cash.max),
          m.payback === null ? '-' : `month ${m.payback.months} (tick ${m.payback.tick})`,
        ];
      }),
    ]),
    'price series: min/max/last, vol = stdev of daily log change',
  ];
  for (const r of res.results) {
    const m = r.metrics;
    for (const [key, ref] of Object.entries(m.referencePrice)) {
      const level = m.priceLevel[key];
      lines.push(
        `seed=${r.seed} ${key} reference ${series(ref, 0)}${level ? `; level ${series(level, 3)}` : ''}`,
      );
    }
    for (const [key, s] of Object.entries(m.commodityPrice)) {
      lines.push(`seed=${r.seed} commodity ${key} ${series(s, 0)}`);
    }
  }
  return lines.join('\n');
}

function main(): number {
  const { values } = parseArgs({
    options: {
      seeds: { type: 'string', default: '5' },
      years: { type: 'string', default: '5' },
      scenario: { type: 'string', default: 'smoke' },
      data: { type: 'boolean', default: false },
      'scenario-file': { type: 'string' },
      'hash-every': { type: 'string', default: '1' },
      'check-ownership': { type: 'boolean', default: false },
      'no-repeat': { type: 'boolean', default: false },
      json: { type: 'string' },
      'update-snapshots': { type: 'boolean', default: false },
    },
    allowPositionals: true,
    args: process.argv.slice(2).filter((a) => a !== '--'),
  });
  const file = values['scenario-file'];
  if (file !== undefined && !values.data) throw new Error('--scenario-file requires --data');
  // pnpm runs the script in the package directory; resolve against where it was invoked.
  const spec = scenarioByName(
    values.scenario,
    values.data
      ? {
          scenarioFile:
            file === undefined || file === DEFAULT_SCENARIO_FILE
              ? file
              : resolve(process.env['INIT_CWD'] ?? process.cwd(), file),
        }
      : undefined,
  );
  const years = parseYears(values.years);
  const hashEvery = parseHashEvery(values['hash-every']);
  const seeds = parseSeeds(values.seeds);
  let res = runSweep({
    seeds,
    years,
    scenario: spec.scenario,
    systems: spec.systems,
    name: spec.name,
    ...(spec.driver === undefined ? {} : { driver: spec.driver }),
    hashEvery,
    checkSliceOwnership: values['check-ownership'],
    repeat: !values['no-repeat'],
  });

  const regressionFile = (): RegressionFile =>
    JSON.parse(readFileSync(HASHES_PATH, 'utf8')) as RegressionFile;
  // The pinned hashes are of the default content.
  if (!values['update-snapshots'] && !values.data) res = checkPinned(regressionFile(), res);

  const source = values.data ? ` data=${spec.scenario.id}` : '';
  console.log(`scenario=${res.scenario}${source} years=${years} hashEvery=${hashEvery}`);
  console.log(formatTable(res));
  if (spec.systems.length > 1) console.log(formatMetrics(res));
  for (const r of res.results) {
    for (const [key, n] of Object.entries(r.metrics.events)) {
      if (/^(command\.rejected:|production\.starved:|loan\.|credit\.)/.test(key)) {
        console.log(`seed=${r.seed} events ${key} x${n}`);
      }
    }
  }
  const skipped = res.results[0]?.skipped ?? [];
  for (const s of skipped) console.log(`SKIPPED ${s.invariant}: ${s.reason}`);
  for (const r of res.results) {
    console.log(`seed=${r.seed} 8-year-end-close evaluated at ${r.yearEndChecks} year ends`);
  }
  for (const r of res.results) {
    for (const v of r.violations.slice(0, 20)) {
      console.log(
        `VIOLATION seed=${v.seed} tick=${v.tick} ${v.invariant}${v.entity ? ` entity=${v.entity}` : ''}: ${v.detail}`,
      );
    }
    if (r.violations.length > 20)
      console.log(`... ${r.violations.length - 20} more (seed ${r.seed})`);
  }

  if (values.json !== undefined) {
    writeFileSync(values.json, JSON.stringify(res, null, 2) + '\n');
    console.log(`wrote ${values.json}`);
  }

  if (values['update-snapshots']) {
    if (values.data) {
      console.log('--update-snapshots does not apply to --data');
    } else {
      try {
        const file = recordHashes(regressionFile(), res);
        writeFileSync(HASHES_PATH, JSON.stringify(file, null, 2) + '\n');
        console.log('updated src/regression/hashes.json');
      } catch (error) {
        console.log(error instanceof Error ? error.message : String(error));
      }
    }
  }

  console.log(res.pass ? 'PASS' : 'FAIL');
  return res.pass ? 0 : 1;
}

process.exitCode = main();
