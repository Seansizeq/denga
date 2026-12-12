import { describe, expect, it } from 'vitest';
import { accountPickerGroupLabel, getAccountPickerGroup, sortAccountPickerItems } from './accountPicker';

describe('accountPicker', () => {
  it('keeps every account and groups cards, cash, crypto, then debt accounts', () => {
    const items = [
      { key: 'loan-z', label: 'Zed debt', section: 'debt' as const },
      { key: 'btc', label: 'Bitcoin', section: 'crypto' as const },
      { key: 'wallet', label: 'Cash', section: 'cash' as const },
      { key: 'card-b', label: 'Beta card', section: 'bank' as const },
      { key: 'stock', label: 'Apple', section: 'stocks' as const },
      { key: 'loan-a', label: 'Alpha debt', section: 'debt' as const },
      { key: 'card-a', label: 'Alpha card', section: 'bank' as const },
    ];

    const sorted = sortAccountPickerItems(items, 'en');

    expect(sorted.map((item) => item.key)).toEqual([
      'card-a',
      'card-b',
      'wallet',
      // Як у гаманці: розділ «Крипта» стоїть над «Акціями».
      'btc',
      'stock',
      'loan-a',
      'loan-z',
    ]);
    expect(sorted.map((item) => getAccountPickerGroup(item.section))).toEqual([
      'bank',
      'bank',
      'cash',
      'crypto',
      'crypto',
      'debt',
      'debt',
    ]);
    expect(new Set(sorted.map((item) => item.key)).size).toBe(items.length);
  });

  it('uses the account key as a deterministic tie-breaker', () => {
    const sorted = sortAccountPickerItems([
      { key: 'card-b', label: 'Card', section: 'bank' as const },
      { key: 'card-a', label: 'Card', section: 'bank' as const },
    ]);

    expect(sorted.map((item) => item.key)).toEqual(['card-a', 'card-b']);
  });
});

describe('accountPicker зі своїми групами', () => {
  const labels = { bank: 'Карти', cash: 'Готівка', crypto: 'Крипта', debt: 'Борг' };

  it('ставить свої групи між готівкою й криптою', () => {
    const items = [
      { key: 'btc', label: 'Bitcoin', section: 'crypto' as const },
      { key: 'envelope', label: 'Їжа', section: 'bank' as const, customGroup: { name: 'Конверти', sortIndex: 10 } },
      { key: 'wallet', label: 'Гаманець', section: 'cash' as const },
      { key: 'card', label: 'Картка', section: 'bank' as const },
    ];
    expect(sortAccountPickerItems(items, 'uk').map((i) => i.key)).toEqual(['card', 'wallet', 'envelope', 'btc']);
  });

  it('тримає групи за їхнім порядком, а не за абеткою', () => {
    const items = [
      { key: 'a', label: 'А', section: 'bank' as const, customGroup: { name: 'Яблука', sortIndex: 20 } },
      { key: 'b', label: 'Б', section: 'bank' as const, customGroup: { name: 'Абрикоси', sortIndex: 30 } },
      { key: 'c', label: 'В', section: 'cash' as const, customGroup: { name: 'Вишні', sortIndex: 10 } },
    ];
    expect(sortAccountPickerItems(items, 'uk').map((i) => i.key)).toEqual(['c', 'a', 'b']);
  });

  it('підписує рахунок групою, якщо вона є', () => {
    expect(
      accountPickerGroupLabel({ key: 'envelope', label: 'Їжа', section: 'bank', customGroup: { name: 'Конверти', sortIndex: 10 } }, labels),
    ).toBe('Конверти');
    expect(accountPickerGroupLabel({ key: 'card', label: 'Картка', section: 'bank' }, labels)).toBe('Карти');
  });
});

describe('accountPicker у порядку гаманця', () => {
  it('sorts by the wallet order inside a section', () => {
    const items = [
      { key: 'alpha', label: 'Alpha', section: 'bank' as const, sortIndex: 20 },
      { key: 'no-order', label: 'Aaa', section: 'bank' as const },
      { key: 'zed', label: 'Zed', section: 'bank' as const, sortIndex: 10 },
      { key: 'cash', label: 'Cash', section: 'cash' as const, sortIndex: 5 },
    ];
    expect(sortAccountPickerItems(items, 'en').map((i) => i.key)).toEqual(['zed', 'alpha', 'no-order', 'cash']);
  });
});

describe('accountPicker не змішує розділи гаманця в одній групі', () => {
  it('keeps crypto before stocks, owed-to-me before owed-by-me, cards before goals', () => {
    const items = [
      { key: 'voo', label: 'VOO', section: 'stocks' as const, sortIndex: 10 },
      { key: 'eth', label: 'ETH', section: 'crypto' as const, sortIndex: 10 },
      { key: 'btc', label: 'BTC', section: 'crypto' as const, sortIndex: 20 },
      { key: 'loan', label: 'Loan', section: 'debt' as const, debtDirection: 'owed_by_me' as const, sortIndex: 10 },
      { key: 'lent', label: 'Lent', section: 'debt' as const, debtDirection: 'owed_to_me' as const, sortIndex: 20 },
      { key: 'car', label: 'Car', section: 'goal' as unknown as 'bank', sortIndex: 10 },
      { key: 'mono', label: 'Mono', section: 'bank' as const, sortIndex: 20 },
    ];
    expect(sortAccountPickerItems(items, 'en').map((i) => i.key)).toEqual(['mono', 'car', 'eth', 'btc', 'voo', 'lent', 'loan']);
  });
});

describe('accountPicker у порядку розділів', () => {
  const items = [
    { key: 'mono', label: 'Mono', section: 'bank' as const },
    { key: 'btc', label: 'BTC', section: 'crypto' as const },
    { key: 'voo', label: 'VOO', section: 'stocks' as const },
    { key: 'wallet', label: 'Wallet', section: 'cash' as const },
    { key: 'env', label: 'Env', section: 'cash' as const, customGroup: { id: 'g1', name: 'Конверти', sortIndex: 10 } },
  ];

  it('ставить групи списку туди, де стоїть перший їхній розділ', () => {
    const order = ['stocks', 'group:g1', 'cash', 'bank', 'crypto'];
    expect(sortAccountPickerItems(items, 'en', order).map((i) => i.key)).toEqual(['voo', 'btc', 'env', 'wallet', 'mono']);
  });
});
