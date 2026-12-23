import { useState, type ReactElement } from 'react';
import { calendarFromTick, money, type Loan } from '@nepo/sim';
import {
  availableCreditFor,
  bankOf,
  interestFor,
  previewLoan,
  type UnderwritingCode,
} from '@nepo/sim/finance';
import {
  Button,
  DataTable,
  Money,
  Panel,
  Stat,
  TextField,
  type Column,
} from '../components/index.js';
import { formatDate, formatMoney, formatPercent } from '../format/index.js';
import {
  moneyText,
  parseIntText,
  parseMoneyText,
  repayLoan,
  requestLoan,
} from '../sim/commands.js';
import { useSelector } from '../sim/hooks.js';
import { loanName, nextPayment, playerBalanceSheet, playerDebt, playerLoans } from '../sim/ops.js';
import { usePlayerCash, usePlayerId } from '../sim/queries-hooks.js';
import { CommandStatus, useCommand, type CommandHandle } from './useCommand.js';

/** Why underwriting says no, in the player's words. */
function rejectionText(
  code: UnderwritingCode,
  bank: NonNullable<ReturnType<typeof bankOf>>,
  equity: number,
): string {
  switch (code) {
    case 'no_bank':
      return 'There is no bank in this scenario.';
    case 'invalid_term':
      return `The term must be ${String(bank.minTermMonths)} to ${String(bank.maxTermMonths)} months.`;
    case 'below_minimum':
      return `The smallest loan is ${formatMoney(bank.minPrincipal)}.`;
    case 'insufficient_equity':
      return `Your equity (${formatMoney(equity)}) is below the bank's minimum of ${formatMoney(bank.minEquity)}.`;
    case 'principal_too_large':
      return `Too large: the bank lends at most ${formatMoney(Math.floor(equity * bank.maxPrincipalToEquity))} (${String(bank.maxPrincipalToEquity)} times your equity).`;
    case 'leverage_exceeded':
      return 'Too much debt: your total liabilities would exceed what the bank accepts.';
  }
}

function LoanForm(): ReactElement | null {
  const player = usePlayerId();
  useSelector((v) => v.version);
  const world = useSelector((v) => v.world);
  const [amount, setAmount] = useState('100000');
  const [term, setTerm] = useState('12');
  const command = useCommand();
  const content = world.scenario.content;
  const state = world.state;
  const bank = bankOf(content);
  const sheet = playerBalanceSheet(state, player);
  if (bank === null || sheet === null) return <p className="note">No bank is available.</p>;

  const principal = parseMoneyText(amount);
  const months = parseIntText(term);
  const policy = state.economy.macro.policyRate;
  const quote =
    principal === null || months === null
      ? null
      : previewLoan(content, sheet, policy, money(principal), months);
  const max = availableCreditFor(sheet, bank);

  return (
    <form
      className="form"
      onSubmit={(e) => {
        e.preventDefault();
        if (player === null || quote?.ok !== true) return;
        command.send(requestLoan(player, quote.value.principal, quote.value.termMonths));
      }}
    >
      <TextField
        label="Amount"
        prefix="$"
        value={amount}
        invalid={principal === null}
        onChange={setAmount}
        hint={
          <>
            Up to <Money value={max} /> over {bank.maxTermMonths} months.
          </>
        }
      />
      <TextField
        label="Term"
        suffix="months"
        inputMode="numeric"
        value={term}
        invalid={months === null}
        onChange={setTerm}
      />
      <div className={quote?.ok === false ? 'quote quote-no' : 'quote'} aria-live="polite">
        {quote === null ? (
          <p className="muted">Enter an amount and a term to see a quote.</p>
        ) : quote.ok ? (
          <dl className="kv">
            <dt>Annual rate (fixed)</dt>
            <dd className="num">{formatPercent(quote.value.annualRate, 2)}</dd>
            <dt>First monthly payment, about</dt>
            <dd>
              <Money
                value={
                  quote.value.firstPrincipalDue +
                  interestFor(quote.value.principal, quote.value.annualRate, 30)
                }
              />
            </dd>
            <dt>of which principal</dt>
            <dd>
              <Money value={quote.value.firstPrincipalDue} />
            </dd>
            <dt>Debt to equity after</dt>
            <dd className="num">{quote.value.leverageAfter.toFixed(2)}</dd>
          </dl>
        ) : (
          <p className="neg">{rejectionText(quote.error.code, bank, sheet.equity)}</p>
        )}
      </div>
      <Button type="submit" variant="primary" disabled={quote?.ok !== true}>
        Request loan
      </Button>
      <CommandStatus command={command} done="Loan paid into your account." />
    </form>
  );
}

/** `command` is owned by `Bank`: a full repayment closes the loan and unmounts this form. */
function RepayForm({
  loan,
  command,
  onSend,
}: {
  loan: Loan;
  command: CommandHandle;
  onSend: () => void;
}): ReactElement {
  const player = usePlayerId();
  const cash = usePlayerCash() ?? 0;
  const [amount, setAmount] = useState('');
  const owed = loan.outstanding + loan.accruedInterest;
  const value = parseMoneyText(amount);
  const short = value !== null && value > cash;
  return (
    <form
      className="form repay"
      onSubmit={(e) => {
        e.preventDefault();
        if (player === null || value === null || value < 1) return;
        command.send(repayLoan(player, loan.id, value));
        onSend();
        setAmount('');
      }}
    >
      <TextField
        label={`Repay ${loanName(loan.id)} early`}
        prefix="$"
        value={amount}
        onChange={setAmount}
        invalid={short}
        hint={
          short ? (
            <span className="neg">More than your cash.</span>
          ) : (
            <>
              Owed now <Money value={owed} />. Interest is paid first.
            </>
          )
        }
      />
      <div className="form-row">
        <Button
          onClick={() => {
            setAmount(moneyText(owed));
          }}
        >
          Full balance
        </Button>
        <Button type="submit" variant="primary" disabled={value === null || value < 1 || short}>
          Repay
        </Button>
      </div>
    </form>
  );
}

export function Bank(): ReactElement {
  const player = usePlayerId();
  const cash = usePlayerCash() ?? 0;
  useSelector((v) => v.version);
  const world = useSelector((v) => v.world);
  const content = world.scenario.content;
  const state = world.state;
  const bank = bankOf(content);
  const loans = playerLoans(state, player);
  const [picked, setPicked] = useState<string | null>(null);
  const open = loans.filter((l) => l.status !== 'closed');
  const selected = open.find((l) => l.id === picked) ?? open[0] ?? null;
  const repayment = useCommand();
  const [repaid, setRepaid] = useState('');
  const credit = player === null ? undefined : state.finance.credit[player];
  const used = Math.max(0, -cash);
  const standing =
    credit?.insolventSince !== null && credit?.insolventSince !== undefined
      ? { label: 'Insolvent', tone: 'negative' as const }
      : loans.some((l) => l.status === 'defaulted')
        ? { label: 'In default', tone: 'negative' as const }
        : used > 0
          ? { label: 'Overdrawn', tone: 'warning' as const }
          : { label: 'Good standing', tone: 'neutral' as const };
  const date = (tick: number): string => formatDate(calendarFromTick(tick, state.epochYear));
  const money$ = (
    key: string,
    header: string,
    width: string,
    value: (l: Loan) => number,
  ): Column<Loan> => ({
    key,
    header,
    width,
    align: 'right',
    render: (l) => <Money value={value(l)} />,
  });
  const columns: Column<Loan>[] = [
    { key: 'name', header: 'Loan', width: '90px', render: (l) => loanName(l.id) },
    money$('principal', 'Borrowed', '130px', (l) => l.principal),
    money$('outstanding', 'Outstanding', '130px', (l) => l.outstanding),
    {
      key: 'rate',
      header: 'Rate',
      width: '70px',
      align: 'right',
      render: (l) => <span className="num">{formatPercent(l.annualRate, 2)}</span>,
    },
    {
      key: 'left',
      header: 'Months left',
      width: '130px',
      align: 'right',
      render: (l) => (
        <span className="num">
          {l.monthsRemaining} of {l.termMonths}
        </span>
      ),
    },
    {
      key: 'next',
      header: 'Next payment',
      width: 'minmax(230px, 1fr)',
      render: (l) => {
        const next = nextPayment(state, content, l);
        return next === null ? (
          <span className="muted">None</span>
        ) : (
          <>
            <Money value={next.principal + next.interest} />{' '}
            <span className="muted num">on {date(next.tick)}</span>
          </>
        );
      },
    },
    {
      key: 'status',
      header: 'Status',
      width: '110px',
      render: (l) => (
        <span
          className={`status status-${l.status === 'defaulted' || l.consecutiveMissed > 0 ? 'warn' : 'ok'}`}
        >
          {l.status === 'active' && l.consecutiveMissed > 0 ? 'Late' : l.status}
        </span>
      ),
    },
  ];

  return (
    <div className="view">
      <div className="stat-grid">
        <Stat
          label="Credit standing"
          value={standing.label}
          tone={standing.tone}
          hint={bank?.name ?? 'No bank'}
        />
        <Stat
          label="Overdraft in use"
          value={<Money value={used} />}
          hint={
            bank === null
              ? undefined
              : `Limit ${formatMoney(bank.overdraftLimit)} at ${formatPercent(bank.overdraftAnnualRate, 0)} a year`
          }
        />
        <Stat
          label="Loan debt"
          value={<Money value={playerDebt(state, player)} />}
          hint="Principal and accrued interest"
        />
        <Stat
          label="Policy rate"
          value={<span>{formatPercent(state.economy.macro.policyRate, 2)}</span>}
          hint="Your rate adds a spread for leverage"
        />
      </div>
      <div className="view-split">
        <div className="view">
          <Panel title={`Loans (${String(loans.length)})`} flush>
            <DataTable
              aria-label="Loans"
              height={Math.min(320, 64 + Math.max(1, loans.length) * 28)}
              rows={loans}
              columns={columns}
              rowKey={(l) => l.id}
              selectedKey={selected?.id ?? null}
              onRowClick={(l) => {
                setPicked(l.id);
              }}
              empty="No loans. The overdraft covers small shortfalls automatically."
            />
          </Panel>
          {(selected !== null || repayment.seqs.length > 0 || repayment.shapeError !== null) && (
            <Panel title="Early repayment">
              {selected !== null && (
                <RepayForm
                  key={selected.id}
                  loan={selected}
                  command={repayment}
                  onSend={() => {
                    setRepaid(loanName(selected.id));
                  }}
                />
              )}
              <CommandStatus command={repayment} done={`Repayment made on ${repaid}.`} />
            </Panel>
          )}
        </div>
        <Panel title="Request a loan">
          <LoanForm />
        </Panel>
      </div>
    </div>
  );
}
