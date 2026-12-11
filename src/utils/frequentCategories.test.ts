import { describe, expect, it } from 'vitest';
import { pickFrequentCategories } from './frequentCategories';

const CATALOG = ['food', 'transport', 'home', 'entertainment', 'health', 'other_expense', 'custom:coffee'];

const tx = (categoryId: string, date = '2026-12-01', type: 'expense' | 'income' | 'transfer' = 'expense') => ({
  categoryId,
  date,
  type,
});

describe('pickFrequentCategories', () => {
  it('falls back to the catalog order when there is no history', () => {
    expect(pickFrequentCategories([], 'expense', CATALOG, 'food', { limit: 3 })).toEqual([
      'food',
      'transport',
      'home',
    ]);
  });

  it('puts the most used first and breaks ties by catalog order', () => {
    const history = [
      tx('health'),
      tx('custom:coffee'),
      tx('custom:coffee'),
      tx('home'),
      tx('health'),
      tx('custom:coffee'),
    ];
    expect(pickFrequentCategories(history, 'expense', CATALOG, 'custom:coffee', { limit: 4 })).toEqual([
      'custom:coffee',
      'health',
      'home',
      'food',
    ]);
  });

  it('breaks a tie by the order set in Settings → Categories', () => {
    const history = [tx('health'), tx('transport')];
    expect(pickFrequentCategories(history, 'expense', CATALOG, 'food', { limit: 3 })).toEqual([
      'transport',
      'health',
      'food',
    ]);
  });

  it('counts only this type and only categories still in the catalog', () => {
    const history = [
      tx('salary', '2026-12-01', 'income'),
      tx('salary', '2026-12-02', 'income'),
      tx('transfer', '2026-12-03', 'transfer'),
      tx('custom:deleted'),
      tx('custom:deleted'),
      tx('home'),
    ];
    expect(pickFrequentCategories(history, 'expense', CATALOG, 'home', { limit: 2 })).toEqual(['home', 'food']);
  });

  it('keeps the chosen category visible even when it is rarely used', () => {
    const history = [tx('food'), tx('food'), tx('transport'), tx('home')];
    expect(pickFrequentCategories(history, 'expense', CATALOG, 'health', { limit: 3 })).toEqual([
      'food',
      'transport',
      'health',
    ]);
  });

  it('does not add a chosen category that is not in the catalog', () => {
    expect(pickFrequentCategories([], 'expense', CATALOG, 'salary', { limit: 2 })).toEqual(['food', 'transport']);
  });

  it('looks only at the most recent operations', () => {
    const history = [
      tx('health', '2026-01-01'),
      tx('health', '2026-01-02'),
      tx('health', '2026-01-03'),
      tx('home', '2026-12-01'),
      tx('home', '2026-12-02'),
    ];
    expect(pickFrequentCategories(history, 'expense', CATALOG, 'home', { limit: 1, window: 2 })).toEqual(['home']);
  });
});
