/** Clearing table (economy.md section 9) and a property over random offer books. */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { money, quantity, type Money, type Quantity } from '../schema/index.js';
import { clearOffers, type ClearingOffer, type ClearingParams } from './clearing.js';

const REF: Money = money(250);
const base: ClearingParams = {
  demand: quantity(1000),
  referencePrice: REF,
  elasticity: 1.5,
  maxCapture: 1.5,
};

function offer(price: number, qty: number): ClearingOffer {
  return { price: money(price), quantity: quantity(qty) };
}

describe('clearOffers', () => {
  it('no offers: nothing sold, no supply', () => {
    expect(clearOffers(base, [])).toEqual({
      sold: [],
      totalSold: 0,
      effectiveSupply: 0,
      capture: [],
      unfilled: [],
    });
  });

  it('one offer at reference sells min(stock, D) and offers its whole stock as supply', () => {
    expect(clearOffers(base, [offer(250, 5000)]).sold).toEqual([1000]);
    expect(clearOffers(base, [offer(250, 5000)]).effectiveSupply).toBe(5000);
    expect(clearOffers(base, [offer(250, 300)]).sold).toEqual([300]);
    expect(clearOffers(base, [offer(250, 300)]).effectiveSupply).toBe(300);
  });

  it('a seller at r >= 1 + 1/eps sells nothing and adds no effective supply', () => {
    // 1 + 1/1.5 = 1.6667 -> 416.67; 417 is above it, 500 is r = 2.
    const r = clearOffers(base, [offer(417, 1000), offer(500, 1000)]);
    expect(r.sold).toEqual([0, 0]);
    expect(r.effectiveSupply).toBe(0);
    expect(r.capture.map((g) => g <= 0)).toEqual([true, true]);
  });

  it('a cheaper seller captures more than D, up to floor(D maxCapture); supply is capped at 1 per unit', () => {
    const r = clearOffers(base, [offer(125, 5000)]); // r = 0.5 -> g = 1.5
    expect(r.capture).toEqual([1.5]);
    expect(r.sold).toEqual([1500]);
    expect(r.effectiveSupply).toBe(5000);
  });

  it('two offers split by w_i / W, and the spill pass moves unfilled demand to the seller with stock', () => {
    // g = 1 and g = 1: want 500 each. Seller 0 has only 200 -> spill 300 goes to seller 1.
    const r = clearOffers(base, [offer(250, 200), offer(250, 5000)]);
    expect(r.sold).toEqual([200, 800]);
    expect(r.totalSold).toBe(1000);
    expect(r.effectiveSupply).toBe(5200);
  });

  it('unequal prices: the cheaper seller gets the larger share', () => {
    // g0 = 1 (at reference), g1 = 1 - 1.5 * (200/250 - 1) = 1.3. W = 2.3.
    const r = clearOffers(base, [offer(250, 5000), offer(200, 5000)]);
    const want0 = Math.floor(1000 * 1 * (1 / 2.3));
    const want1 = Math.floor(1000 * 1.3 * (1.3 / 2.3));
    expect(r.sold).toEqual([want0, want1]);
    expect(want1).toBeGreaterThan(want0);
    // The grand total never exceeds floor(D max g).
    expect(r.totalSold).toBeLessThanOrEqual(Math.floor(1000 * 1.3));
  });

  it('empty offers carry no weight and do not dilute stocked sellers', () => {
    const r = clearOffers(base, [offer(250, 0), offer(250, 5000)]);
    expect(r.sold).toEqual([0, 1000]);
  });

  it('spill is capped by the own curve floor(D g_i) of the seller receiving it (ops-1)', () => {
    // Seller 0 cheap (g = 1.5) but tiny stock; seller 1 expensive (g = 0.4) with plenty.
    // W = 1.9; want0 = floor(1000 * 1.5 * 1.5/1.9) = 1184 -> sold 10, unfilled 1174;
    // want1 = floor(1000 * 0.4 * 0.4/1.9) = 84. Seller 1's own curve allows floor(1000 * 0.4) = 400,
    // so it takes 316 of the spill, not all 1174.
    const r = clearOffers(base, [offer(125, 10), offer(350, 100_000)]);
    expect(r.sold).toEqual([10, 400]);
    expect(r.totalSold).toBe(410);
    expect(r.unfilled).toEqual([1174, 0]);
  });

  it('a decoy that sells out cannot push demand to a seller priced above the zero-demand price (ops-1)', () => {
    // 1 + 1/1.5 -> 416.67: sellers at 417 and at an extreme price have g = 0 and sell nothing,
    // whatever the decoy leaves unfilled. Order must not matter.
    const extreme = Number.MAX_SAFE_INTEGER;
    const a = clearOffers(base, [offer(1, 1), offer(417, 5000), offer(extreme, 5000)]);
    expect(a.sold).toEqual([1, 0, 0]);
    expect(a.unfilled).toEqual([1499, 0, 0]);
    const b = clearOffers(base, [offer(extreme, 5000), offer(417, 5000), offer(1, 1)]);
    expect(b.sold).toEqual([0, 0, 1]);
    expect(b.unfilled).toEqual([0, 0, 1499]);
  });

  it('unfilled is the unserved demand of each offer at its own price (for retail unmet demand, ops-3)', () => {
    // Sole seller below reference: g = 1.5 -> 1500 buyers, 800 on the shelf.
    expect(clearOffers(base, [offer(125, 800)]).unfilled).toEqual([700]);
    // Sole seller above reference: g = 1 - 1.5 * (375/250 - 1) = 0.25 -> 250 buyers.
    expect(clearOffers(base, [offer(375, 100)]).unfilled).toEqual([150]);
    expect(clearOffers(base, [offer(375, 5000)]).unfilled).toEqual([0]);
    // Two sellers that both run out: the shares are not double counted (500 each, not 1000 each).
    const both = clearOffers(base, [offer(250, 100), offer(250, 100)]);
    expect(both.sold).toEqual([100, 100]);
    expect(both.unfilled).toEqual([400, 400]);
    // A seller that receives spill has no unfilled demand; the one that ran out keeps its own.
    const spill = clearOffers(base, [offer(250, 200), offer(250, 5000)]);
    expect(spill.sold).toEqual([200, 800]);
    expect(spill.unfilled).toEqual([300, 0]);
    // Empty and priced-out offers have none; no offers, no entries.
    expect(clearOffers(base, [offer(250, 0), offer(500, 100)]).unfilled).toEqual([0, 0]);
    expect(clearOffers({ ...base, demand: quantity(0) }, [offer(250, 100)]).unfilled).toEqual([0]);
  });

  it('zero demand sells nothing but still tallies supply', () => {
    const r = clearOffers({ ...base, demand: quantity(0) }, [offer(250, 100)]);
    expect(r.sold).toEqual([0]);
    expect(r.effectiveSupply).toBe(100);
  });

  it('property: no seller beats its own curve; sold_i <= min(quantity_i, floor(D g_i)); totals bounded; unfilled consistent', () => {
    // Prices include the reference, the zero-demand region and extreme values; stock includes 0
    // (decoys with one unit and empty shelves are the ops-1 trigger).
    const priceArb = fc.oneof(
      fc.integer({ min: 1, max: 5 * REF }),
      fc.constantFrom(1, REF, 2 * REF, 1_000_000, Number.MAX_SAFE_INTEGER),
    );
    const qtyArb = fc.oneof(
      fc.integer({ min: 0, max: 20_000 }),
      fc.constantFrom(0, 1, 1_000_000_000),
    );
    const offerArb = fc.record({
      price: priceArb.map((p) => money(p)),
      quantity: qtyArb.map((q) => quantity(q)),
    });
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 50_000 }),
        fc.double({ min: 0, max: 5, noNaN: true }),
        fc.double({ min: 1, max: 3, noNaN: true }),
        fc.array(offerArb, { maxLength: 8 }),
        (D, elasticity, maxCapture, offers) => {
          const r = clearOffers(
            { demand: quantity(D), referencePrice: REF, elasticity, maxCapture },
            offers,
          );
          expect(r.sold).toHaveLength(offers.length);
          expect(r.unfilled).toHaveLength(offers.length);
          let sum = 0;
          let qtySum = 0;
          let unfilledSum = 0;
          let soldBySoldOut = 0;
          r.sold.forEach((s: Quantity, i) => {
            const qty = offers[i]?.quantity ?? 0;
            const g = r.capture[i] ?? 0;
            const ownCurve = Math.floor(D * g);
            const unfilled = r.unfilled[i] ?? -1;
            expect(Number.isInteger(s)).toBe(true);
            expect(s).toBeGreaterThanOrEqual(0);
            expect(s).toBeLessThanOrEqual(qty);
            // The per-seller bound (ops-1/ops-2): never more than the seller's own demand curve.
            expect(s).toBeLessThanOrEqual(ownCurve);
            if (g <= 0 || qty === 0) expect(s).toBe(0);
            // Unfilled demand at the offer's own price: only for a seller that sold out, and
            // never beyond its own curve.
            expect(Number.isInteger(unfilled)).toBe(true);
            expect(unfilled).toBeGreaterThanOrEqual(0);
            expect(s + unfilled).toBeLessThanOrEqual(ownCurve);
            if (unfilled > 0) expect(s).toBe(qty);
            if (qty === 0) expect(unfilled).toBe(0);
            sum += s;
            qtySum += qty;
            unfilledSum += unfilled;
            if (unfilled > 0) soldBySoldOut += s;
          });
          expect(sum).toBe(r.totalSold);
          const gmax = Math.max(0, ...r.capture);
          expect(sum).toBeLessThanOrEqual(Math.floor(D * gmax));
          expect(sum).toBeLessThanOrEqual(Math.floor(D * maxCapture));
          // No double counting: the sold-out sellers' sales plus all unfilled demand fit in the
          // market (buyers who then bought elsewhere stay unfilled for the store they left).
          expect(soldBySoldOut + unfilledSum).toBeLessThanOrEqual(Math.floor(D * gmax));
          expect(r.effectiveSupply).toBeGreaterThanOrEqual(0);
          expect(r.effectiveSupply).toBeLessThanOrEqual(qtySum);
          expect(Number.isFinite(r.effectiveSupply)).toBe(true);
        },
      ),
      { numRuns: 2000 },
    );
  });

  it('property: a sole seller sells min(stock, floor(D g)) and reports the rest of its curve as unfilled', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 50_000 }),
        fc.integer({ min: 1, max: 5 * REF }),
        fc.integer({ min: 0, max: 20_000 }),
        (D, price, qty) => {
          const r = clearOffers({ ...base, demand: quantity(D) }, [offer(price, qty)]);
          const curve = Math.floor(D * (r.capture[0] ?? 0));
          expect(r.sold).toEqual([Math.min(qty, curve)]);
          expect(r.unfilled).toEqual([qty === 0 ? 0 : Math.max(0, curve - qty)]);
        },
      ),
      { numRuns: 500 },
    );
  });
});
