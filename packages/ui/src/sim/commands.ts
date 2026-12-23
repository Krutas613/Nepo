/**
 * Command construction: pure functions from form values to exact `CommandInput` payloads, plus the
 * money/quantity parsers the forms share. Views call these, then `store.dispatch`.
 */
import {
  money,
  quantity,
  type CityId,
  type CommandInput,
  type CompanyId,
  type FacilityId,
  type FacilityTypeId,
  type LoanId,
  type ProductId,
  type RecipeId,
  type StoreFormatId,
  type StoreId,
} from '@nepo/sim';

/** Typed dollars (`1,234.5`) to integer minor units without float rounding; `null` if invalid. */
export function parseMoneyText(text: string): number | null {
  const match = /^(\d{1,13})?(?:\.(\d{0,2}))?$/.exec(text.trim().replace(/[$,]/g, ''));
  if (match === null || (match[1] === undefined && (match[2] ?? '') === '')) return null;
  return Number(match[1] ?? '0') * 100 + Number((match[2] ?? '').padEnd(2, '0'));
}

/** A whole number >= 0, or `null`. */
export function parseIntText(text: string): number | null {
  const cleaned = text.trim().replace(/,/g, '');
  return /^\d{1,12}$/.test(cleaned) ? Number(cleaned) : null;
}

/** Minor units to the text a money input shows (`1234` -> `12.34`). */
export function moneyText(minor: number): string {
  return `${String(Math.floor(minor / 100))}.${String(minor % 100).padStart(2, '0')}`;
}

export function buildFacility(
  player: CompanyId,
  facilityTypeId: FacilityTypeId,
  cityId: CityId,
): CommandInput {
  return {
    type: 'facility.build',
    issuer: player,
    payload: { companyId: player, facilityTypeId, cityId },
  };
}

export function setRecipe(
  player: CompanyId,
  facilityId: FacilityId,
  recipeId: RecipeId | null,
): CommandInput {
  return { type: 'facility.set_recipe', issuer: player, payload: { facilityId, recipeId } };
}

export function setProduction(
  player: CompanyId,
  facilityId: FacilityId,
  targetBatches: number,
): CommandInput {
  return {
    type: 'facility.set_production',
    issuer: player,
    payload: { facilityId, targetBatches: quantity(targetBatches) },
  };
}

export function buildStore(
  player: CompanyId,
  storeFormatId: StoreFormatId,
  cityId: CityId,
): CommandInput {
  return {
    type: 'store.build',
    issuer: player,
    payload: { companyId: player, storeFormatId, cityId },
  };
}

/** `price === null` follows the reference price. */
export function setPrice(
  player: CompanyId,
  storeId: StoreId,
  productId: ProductId,
  price: number | null,
): CommandInput {
  return {
    type: 'store.set_price',
    issuer: player,
    payload: { storeId, productId, price: price === null ? null : money(price) },
  };
}

export function setRestockPolicy(
  player: CompanyId,
  storeId: StoreId,
  productId: ProductId,
  sourceFacilityId: FacilityId | null,
  targetStock: number,
): CommandInput {
  return {
    type: 'store.set_restock_policy',
    issuer: player,
    payload: { storeId, productId, sourceFacilityId, targetStock: quantity(targetStock) },
  };
}

export function requestLoan(
  player: CompanyId,
  principal: number,
  termMonths: number,
): CommandInput {
  return {
    type: 'loan.request',
    issuer: player,
    payload: { companyId: player, principal: money(principal), termMonths },
  };
}

export function repayLoan(player: CompanyId, loanId: LoanId, amount: number): CommandInput {
  return { type: 'loan.repay', issuer: player, payload: { loanId, amount: money(amount) } };
}
