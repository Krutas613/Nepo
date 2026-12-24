/**
 * Incremental replay of the journal (ARCHITECTURE.md section 13, item 8): the balance changes of a
 * tick equal that tick's posted lines. `checkLedgerInvariants` replays the journal as it stands now,
 * so history rewritten together with the balances still replays; this tally keeps what was posted
 * when it was posted, and so catches it. Like `GoodsTracker` it must observe every tick from tick 0.
 */
import type { World } from '@nepo/sim/engine';
import type { AccountCode, CompanyId } from '@nepo/sim/schema';

export interface LedgerTallyViolation {
  entity?: string;
  detail: string;
}

export class LedgerTally {
  /** Findings of the last `observe`. */
  violations: LedgerTallyViolation[] = [];
  private readonly balances = new Map<string, number>();
  private consumed = 0;
  private lastId: string | undefined;

  /** Call once after `createWorld` and once after every `step`. */
  observe(world: World): void {
    const { journal, entities } = world.state.accounting;
    this.violations = [];
    if (this.consumed > 0 && journal[this.consumed - 1]?.id !== this.lastId) {
      this.violations.push({
        detail: `posted journal history changed: entry ${this.consumed - 1} is no longer ${String(this.lastId)}`,
      });
    }
    for (let i = this.consumed; i < journal.length; i++) {
      const entry = journal[i];
      if (entry === undefined) continue;
      for (const line of entry.lines) {
        const key = `${entry.entityId}|${line.account}`;
        this.balances.set(key, (this.balances.get(key) ?? 0) + line.debit - line.credit);
      }
    }
    this.consumed = journal.length;
    this.lastId = journal[journal.length - 1]?.id;

    for (const id of Object.keys(entities).sort() as CompanyId[]) {
      const accounts = entities[id]?.accounts ?? {};
      for (const code of Object.keys(accounts).sort() as AccountCode[]) {
        const balance = entities[id]?.accounts[code]?.balance ?? 0;
        const expected = this.balances.get(`${id}|${code}`) ?? 0;
        if (balance !== expected) {
          this.violations.push({
            entity: id,
            detail: `account ${code}: balance ${balance} !== ${expected} posted tick by tick`,
          });
        }
      }
    }
  }
}
