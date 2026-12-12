import { describe, expect, it } from 'vitest';
import { defaultSectionOrder, orderSections, walletSectionIdOf } from './accountSections';

const group = (id: string, sortIndex: number) => ({ id, name: id, color: '#2EC4B6', sortIndex });

describe('accountSections', () => {
  it('типовий порядок: картки, готівка, свої групи, крипта … борги', () => {
    expect(defaultSectionOrder([group('b', 20), group('a', 10)])).toEqual([
      'bank', 'cash', 'group:a', 'group:b', 'crypto', 'stocks', 'goal', 'debt-owed-to-me', 'debt-owed-by-me',
    ]);
  });

  it('порожній збережений порядок — типовий', () => {
    expect(orderSections(['bank', 'cash', 'crypto'], [])).toEqual(['bank', 'cash', 'crypto']);
  });

  it('тримає збережений порядок', () => {
    expect(orderSections(['bank', 'cash', 'crypto'], ['crypto', 'bank', 'cash'])).toEqual(['crypto', 'bank', 'cash']);
  });

  it('новий розділ стає після свого типового попередника', () => {
    expect(orderSections(['bank', 'cash', 'group:new', 'crypto'], ['cash', 'crypto', 'bank'])).toEqual([
      'cash', 'group:new', 'crypto', 'bank',
    ]);
    expect(orderSections(['bank', 'cash'], ['cash'])).toEqual(['bank', 'cash']);
  });

  it('видалений розділ пропускає', () => {
    expect(orderSections(['bank', 'cash'], ['group:gone', 'cash', 'bank'])).toEqual(['cash', 'bank']);
  });

  it('визначає розділ гаманця для рахунку', () => {
    expect(walletSectionIdOf({ section: 'cash', groupId: 'g1' })).toBe('group:g1');
    expect(walletSectionIdOf({ section: 'debt', debtDirection: 'owed_by_me' })).toBe('debt-owed-by-me');
    expect(walletSectionIdOf({ section: 'debt' })).toBe('debt-owed-to-me');
    expect(walletSectionIdOf({ section: 'goal' })).toBe('goal');
  });
});
