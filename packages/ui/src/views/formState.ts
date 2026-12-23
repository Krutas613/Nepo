/**
 * What a form or dialog shows, derived from what the sim holds and what the player has typed. Pure,
 * so the cases a static render cannot reach (drafts, failed saves) can be unit tested.
 *
 * The sim cannot tell "never set" from "set to None/0", so the stored value is always shown as it
 * is. A default is only filled in for a companion field once the player picks something.
 */
export function productionFields(input: {
  recipeNow: string;
  targetNow: string;
  recipeDraft: string | null;
  targetDraft: string | null;
  capacity: number;
}): { recipe: string; target: string; idle: boolean } {
  const idle = input.recipeNow === '' && input.targetNow === '0';
  const recipe = input.recipeDraft ?? input.recipeNow;
  const suggested = idle && recipe !== '' ? String(input.capacity) : input.targetNow;
  return { recipe, target: input.targetDraft ?? suggested, idle };
}

export function restockFields(input: {
  /** `null` while the shelf line does not exist. */
  settings: { sourceFacilityId: string | null; targetStock: number } | null;
  sourceDraft: string | null;
  targetDraft: string | null;
  /** Suggested on a shelf that does not exist yet. */
  defaultSource: string;
  capacity: number;
}): { source: string; target: string; idle: boolean } {
  const { settings } = input;
  // Setting a price creates a line with no source and a target of 0: still nothing to restock.
  const idle =
    settings === null || (settings.sourceFacilityId === null && settings.targetStock === 0);
  const source =
    input.sourceDraft ??
    (settings === null ? input.defaultSource : (settings.sourceFacilityId ?? ''));
  const suggested =
    settings === null || (idle && source !== '') ? input.capacity : settings.targetStock;
  return { source, target: input.targetDraft ?? String(suggested), idle };
}

/** The saved-games notices, without repeating what the last action already reported. */
export function saveListNotices(input: {
  problem: string | null;
  message: string | null;
  count: number;
}): { problem: string | null; empty: boolean } {
  return {
    problem: input.problem === input.message ? null : input.problem,
    // With a storage problem an empty list says nothing about what is saved.
    empty: input.count === 0 && input.problem === null,
  };
}
