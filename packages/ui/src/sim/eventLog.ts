/**
 * Event ring buffers. A running game emits a handful of bookkeeping events per site per day
 * (`ledger.posted`, `store.sold`, ...); with one shared ring they would push out the rare events a
 * player must not miss (rejections, construction, loans, credit) within weeks. So there are two
 * rings, `notable` and `routine`, each capped on its own, merged in emission order for display.
 * The journal (Ledger view) is the durable record of money; this buffer is only a feed.
 */
import type { Event, EventType } from '@nepo/sim';

export const NOTABLE_CAP = 4_000;
export const ROUTINE_CAP = 6_000;
export const EVENT_BUFFER_CAP = NOTABLE_CAP + ROUTINE_CAP;

/** High-frequency types (one or more per site per day). */
export const ROUTINE_TYPES: ReadonlySet<EventType> = new Set<EventType>([
  'ledger.posted',
  'commodity.purchased',
  'production.completed',
  'production.starved',
  'store.restocked',
  'store.sold',
]);

class Ring {
  private items: Event[] = [];
  constructor(private readonly cap: number) {}

  push(event: Event): void {
    this.items.push(event);
    // Trim in chunks so the cost is amortised O(1).
    if (this.items.length > this.cap * 1.25) this.items = this.items.slice(-this.cap);
  }

  view(): readonly Event[] {
    return this.items.length > this.cap ? this.items.slice(-this.cap) : this.items;
  }
}

export class EventLog {
  private notable = new Ring(NOTABLE_CAP);
  private routine = new Ring(ROUTINE_CAP);

  push(event: Event): void {
    (ROUTINE_TYPES.has(event.type) ? this.routine : this.notable).push(event);
  }

  clear(): void {
    this.notable = new Ring(NOTABLE_CAP);
    this.routine = new Ring(ROUTINE_CAP);
  }

  /** A new array, newest last, ordered by (tick, seq). */
  snapshot(): readonly Event[] {
    const a = this.notable.view();
    const b = this.routine.view();
    const out: Event[] = [];
    let i = 0;
    let j = 0;
    while (i < a.length || j < b.length) {
      const x = a[i];
      const y = b[j];
      if (y === undefined || (x !== undefined && (x.tick - y.tick || x.seq - y.seq) <= 0)) {
        if (x !== undefined) out.push(x);
        i += 1;
      } else {
        out.push(y);
        j += 1;
      }
    }
    return out;
  }
}
