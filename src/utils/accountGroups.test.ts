import { describe, expect, it } from 'vitest';
import { parseAccountGroups, resolveAccountGroup, splitByGroup, type AccountGroup } from './accountGroups';

const envelopes: AccountGroup = { id: 'g1', name: 'Конверти', color: '#2EC4B6', sortIndex: 10 };
const groups = new Map([[envelopes.id, envelopes]]);

describe('parseAccountGroups', () => {
  it('відкидає биті рядки й сортує за sortIndex', () => {
    expect(
      parseAccountGroups([
        { id: 'g2', name: 'Депозити', color: '#E86FB0', sortIndex: 20 },
        null,
        { id: '', name: 'Без id', color: '#2EC4B6', sortIndex: 5 },
        { id: 'g3', name: '', color: '#2EC4B6', sortIndex: 5 },
        { id: 'g1', name: 'Конверти', color: '#2EC4B6', sortIndex: 10 },
      ]).map((g) => g.id),
    ).toEqual(['g1', 'g2']);
  });

  it('не падає на не-масиві', () => {
    expect(parseAccountGroups(undefined)).toEqual([]);
    expect(parseAccountGroups({})).toEqual([]);
  });
});

describe('resolveAccountGroup', () => {
  it('дає групу банку й готівці', () => {
    expect(resolveAccountGroup({ section: 'bank', groupId: 'g1' }, groups)).toBe(envelopes);
    expect(resolveAccountGroup({ section: 'cash', groupId: 'g1' }, groups)).toBe(envelopes);
  });

  it('не дає групу крипті, навіть із тим самим groupId', () => {
    expect(resolveAccountGroup({ section: 'crypto', groupId: 'g1' }, groups)).toBeNull();
  });

  it('невідома чи порожня група — рахунок лишається у своєму розділі', () => {
    expect(resolveAccountGroup({ section: 'bank', groupId: 'gone' }, groups)).toBeNull();
    expect(resolveAccountGroup({ section: 'bank', groupId: null }, groups)).toBeNull();
    expect(resolveAccountGroup({ section: 'bank' }, groups)).toBeNull();
  });
});

describe('splitByGroup', () => {
  const deposits: AccountGroup = { id: 'g2', name: 'Депозити', color: '#E86FB0', sortIndex: 20 };
  const rows = [
    { key: 'food', section: 'bank', groupId: 'g1' },
    { key: 'coin', section: 'crypto', groupId: 'g1' },
    { key: 'lost', section: 'cash', groupId: 'gone' },
    { key: 'card', section: 'bank', groupId: null },
  ];

  it('кладе грошовий рахунок у його групу, решту лишає у своїх розділах', () => {
    const { ungrouped, byGroup } = splitByGroup(rows, [envelopes, deposits]);
    expect(ungrouped.map((r) => r.key)).toEqual(['coin', 'lost', 'card']);
    expect(byGroup.map(({ group, rows: inGroup }) => [group.id, inGroup.map((r) => r.key)])).toEqual([
      ['g1', ['food']],
    ]);
  });

  it('тримає порядок груп', () => {
    const { byGroup } = splitByGroup(
      [
        { key: 'a', section: 'bank', groupId: 'g2' },
        { key: 'b', section: 'bank', groupId: 'g1' },
      ],
      [envelopes, deposits],
    );
    expect(byGroup.map(({ group }) => group.id)).toEqual(['g1', 'g2']);
  });
});
