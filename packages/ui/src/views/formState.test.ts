import { describe, expect, it } from 'vitest';
import { saveErrorText, STORE_UNAVAILABLE_TEXT, StoreUnavailableError } from '../sim/saves.js';
import { productionFields, restockFields, saveListNotices } from './formState.js';

const untouched = { recipeDraft: null, targetDraft: null, capacity: 200 };

describe('production fields', () => {
  it('shows None and 0 as they are', () => {
    expect(productionFields({ ...untouched, recipeNow: '', targetNow: '0' })).toEqual({
      recipe: '',
      target: '0',
      idle: true,
    });
  });

  it('suggests capacity once a recipe is picked on an idle plant', () => {
    const idle = { ...untouched, recipeNow: '', targetNow: '0', recipeDraft: 'bread_batch' };
    expect(productionFields(idle).target).toBe('200');
    expect(productionFields({ ...idle, targetDraft: '5' }).target).toBe('5');
  });

  it('keeps a stored target when only one of the two is set', () => {
    const set = { ...untouched, recipeNow: 'bread_batch', targetNow: '0' };
    expect(productionFields(set).target).toBe('0');
    const none = { ...untouched, recipeNow: '', targetNow: '7', recipeDraft: 'bread_batch' };
    expect(productionFields(none).target).toBe('7');
  });
});

describe('restock fields', () => {
  const base = { sourceDraft: null, targetDraft: null, defaultSource: 'plant', capacity: 1000 };
  const priceOnly = { sourceFacilityId: null, targetStock: 0 };

  it('suggests a source and a full shelf before there is a shelf line', () => {
    expect(restockFields({ ...base, settings: null })).toMatchObject({
      source: 'plant',
      target: '1000',
    });
  });

  it('suggests a full shelf when a source is picked after only a price was set', () => {
    expect(restockFields({ ...base, settings: priceOnly })).toMatchObject({
      source: '',
      target: '0',
    });
    expect(restockFields({ ...base, settings: priceOnly, sourceDraft: 'plant' }).target).toBe(
      '1000',
    );
  });

  it('keeps a target of 0 that was stored with a source', () => {
    const settings = { sourceFacilityId: 'plant', targetStock: 0 };
    expect(restockFields({ ...base, settings }).target).toBe('0');
    expect(restockFields({ ...base, settings, sourceDraft: 'other' }).target).toBe('0');
    expect(restockFields({ ...base, settings, sourceDraft: '' }).target).toBe('0');
  });
});

describe('save dialog notices', () => {
  const problem = STORE_UNAVAILABLE_TEXT;

  it('says an unavailable store once, and does not claim there are no saves', () => {
    expect(saveListNotices({ problem, message: problem, count: 0 })).toEqual({
      problem: null,
      empty: false,
    });
    expect(saveListNotices({ problem, message: null, count: 0 })).toEqual({
      problem,
      empty: false,
    });
    expect(saveListNotices({ problem: null, message: null, count: 0 }).empty).toBe(true);
  });

  it('does not advise deleting saves when storage is unavailable', () => {
    const text = saveErrorText(new StoreUnavailableError());
    expect(text).toContain('Export');
    expect(text).not.toContain('delete');
  });
});
