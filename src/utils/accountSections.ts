import type { AccountGroup } from './accountGroups';

/**
 * Вбудовані розділи гаманця. Ті самі id знає сервер
 * (`BUILTIN_SECTION_IDS` у `server/account-groups.js`): лише їх і свої групи
 * (`group:<id>`) він приймає в порядку.
 */
export const BUILTIN_SECTION_IDS = [
  'bank',
  'cash',
  'crypto',
  'stocks',
  'goal',
  'debt-owed-to-me',
  'debt-owed-by-me',
] as const;

export const groupSectionId = (groupId: string): string => `group:${groupId}`;

/** Порядок, поки людина нічого не рухала: свої групи — після готівки. */
export const defaultSectionOrder = (groups: readonly Pick<AccountGroup, 'id' | 'sortIndex'>[]): string[] => [
  'bank',
  'cash',
  ...[...groups].sort((a, b) => a.sortIndex - b.sortIndex).map((g) => groupSectionId(g.id)),
  'crypto',
  'stocks',
  'goal',
  'debt-owed-to-me',
  'debt-owed-by-me',
];

/**
 * Збережений порядок поверх типового. Розділ, якого в збереженому немає (нова
 * група), стає одразу після свого попередника в типовому порядку, а не в
 * кінець. Те, чого вже немає (видалена група), пропускається.
 */
export const orderSections = (defaults: readonly string[], saved: readonly string[]): string[] => {
  const known = new Set(defaults);
  const result = saved.filter((id, i) => known.has(id) && saved.indexOf(id) === i);
  defaults.forEach((id, i) => {
    if (result.includes(id)) return;
    const before = defaults[i - 1];
    const at = before === undefined ? -1 : result.indexOf(before);
    result.splice(at + 1, 0, id);
  });
  return result;
};

/** Розділ гаманця, під яким стоїть рахунок. */
export const walletSectionIdOf = (item: {
  section: string;
  debtDirection?: string | null;
  groupId?: string | null;
}): string => {
  if (item.groupId) return groupSectionId(item.groupId);
  if (item.section === 'debt') return item.debtDirection === 'owed_by_me' ? 'debt-owed-by-me' : 'debt-owed-to-me';
  return item.section;
};
