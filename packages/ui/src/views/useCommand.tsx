/**
 * Command feedback shared by every form: shape errors come back from `dispatch` at once; semantic
 * rejections arrive as `command.rejected` after the next day; otherwise the command applied.
 */
import { useState, type ReactElement } from 'react';
import type { CommandInput } from '@nepo/sim';
import { formatMoney } from '../format/index.js';
import { useGameStore, useSelector } from '../sim/hooks.js';

/** Codes whose sim message quotes money in raw minor units. */
const MONEY_CODES = new Set([
  'insufficient_cash',
  'principal_too_large',
  'below_minimum',
  'insufficient_equity',
]);

export function humanReason(code: string, reason: string): string {
  return MONEY_CODES.has(code)
    ? reason.replace(/(?<![\w.#])\d{3,}(?![\w.])/g, (n) => formatMoney(Number(n)))
    : reason;
}

export interface CommandHandle {
  send: (...inputs: CommandInput[]) => void;
  shapeError: string | null;
  seqs: readonly number[];
}

export function useCommand(): CommandHandle {
  const store = useGameStore();
  const [sent, setSent] = useState<{
    seqs: number[];
    error: string | null;
    gameId: number;
  } | null>(null);
  const gameId = useSelector((v) => v.gameId);
  const current = sent !== null && sent.gameId === gameId ? sent : null;
  return {
    seqs: current?.seqs ?? [],
    shapeError: current?.error ?? null,
    send: (...inputs) => {
      const seqs: number[] = [];
      let error: string | null = null;
      for (const input of inputs) {
        const result = store.dispatch(input);
        if (result.ok) seqs.push(result.seq);
        else error = result.error.issues.join('; ');
      }
      setSent({ seqs, error, gameId: store.getView().gameId });
    },
  };
}

export function CommandStatus(props: {
  command: CommandHandle;
  /** Shown once the command has executed without rejection. */
  done: string;
}): ReactElement | null {
  const { seqs, shapeError } = props.command;
  const rejection = useSelector(
    (v) => v.rejections.find((r) => seqs.includes(r.commandSeq)) ?? null,
  );
  const queued = useSelector((v) =>
    v.world.state.pendingCommands.some((c) => seqs.includes(c.seq)),
  );
  if (shapeError !== null) {
    return (
      <p className="form-status neg" role="alert">
        Invalid command: {shapeError}
      </p>
    );
  }
  if (rejection !== null) {
    return (
      <p className="form-status neg" role="alert">
        Rejected: {humanReason(rejection.code, rejection.reason)}{' '}
        <span className="num muted">({rejection.code})</span>
      </p>
    );
  }
  if (seqs.length === 0) return null;
  return (
    <p className={queued ? 'form-status muted' : 'form-status pos'} role="status">
      {queued ? 'Queued. Takes effect on the next day: press Play or Step.' : props.done}
    </p>
  );
}
