import { defaultSectionOrder, groupSectionId, walletSectionIdOf } from './accountSections';

export type AccountSection = 'bank' | 'cash' | 'crypto' | 'stocks' | 'debt';
export type AccountPickerGroup = 'bank' | 'cash' | 'crypto' | 'debt';

export type AccountPickerItem = {
  key: string;
  label: string;
  section: AccountSection;
  /** Своя група: рахунок стоїть під її назвою, між готівкою й криптою. */
  customGroup?: { id?: string; name: string; sortIndex: number } | null;
  /** Місце в гаманці, яке людина виставила сама. Без нього — у кінець групи. */
  sortIndex?: number;
  /** Борг: «мені винні» стоять у гаманці окремим розділом перед «я винен». */
  debtDirection?: 'owed_to_me' | 'owed_by_me' | null;
};

/** Заголовок, під яким рахунок стоїть у списку вибору. */
export const accountPickerGroupLabel = (
  item: AccountPickerItem,
  labels: Record<AccountPickerGroup, string>,
): string => item.customGroup?.name ?? labels[getAccountPickerGroup(item.section)];

export const inferAccountSectionFromKey = (key: string): AccountSection => {
  if (key === 'wallet' || key === 'cash') return 'cash';
  if (['crypto', 'sol', 'ton', 'usdt', 'btc', 'eth'].includes(key)) return 'crypto';
  if (key === 'misha' || key === 'debt') return 'debt';
  return 'bank';
};

export const getAccountPickerGroup = (section: AccountSection): AccountPickerGroup => {
  if (section === 'debt') return 'debt';
  if (section === 'crypto' || section === 'stocks') return 'crypto';
  if (section === 'cash') return 'cash';
  return 'bank';
};

/** Група списку: вбудована (кілька розділів гаманця під одним заголовком) чи своя. */
const pickerGroupKey = (item: AccountPickerItem): string =>
  item.customGroup ? groupSectionId(item.customGroup.id ?? item.customGroup.name) : getAccountPickerGroup(item.section);

const itemSectionId = (item: AccountPickerItem): string =>
  walletSectionIdOf({
    section: item.section,
    debtDirection: item.debtDirection,
    groupId: item.customGroup ? (item.customGroup.id ?? item.customGroup.name) : null,
  });

/**
 * У порядку гаманця: група списку стоїть там, де перший її розділ у
 * `sectionOrder`; усередині — розділи в тому ж порядку, далі місце рахунку в
 * розділі, далі абетка. Без `sectionOrder` — типовий порядок гаманця.
 */
export const sortAccountPickerItems = <T extends AccountPickerItem>(
  items: readonly T[],
  locale?: string,
  sectionOrder?: readonly string[],
): T[] => {
  const collator = new Intl.Collator(locale, { sensitivity: 'base', numeric: true });
  const customGroups = new Map<string, { id: string; sortIndex: number; name: string }>();
  for (const item of items) {
    if (!item.customGroup) continue;
    const id = item.customGroup.id ?? item.customGroup.name;
    customGroups.set(id, { id, sortIndex: item.customGroup.sortIndex, name: item.customGroup.name });
  }
  const order = sectionOrder ?? defaultSectionOrder(
    [...customGroups.values()].sort((a, b) => a.sortIndex - b.sortIndex || collator.compare(a.name, b.name))
      .map((g, i) => ({ id: g.id, sortIndex: i })),
  );
  const sectionRank = (item: AccountPickerItem): number => {
    const i = order.indexOf(itemSectionId(item));
    return i === -1 ? order.length : i;
  };
  const groupRanks = new Map<string, number>();
  for (const item of items) {
    const key = pickerGroupKey(item);
    groupRanks.set(key, Math.min(groupRanks.get(key) ?? Infinity, sectionRank(item)));
  }
  return [...items].sort((a, b) => {
    const groupDiff = (groupRanks.get(pickerGroupKey(a)) ?? 0) - (groupRanks.get(pickerGroupKey(b)) ?? 0);
    if (groupDiff !== 0) return groupDiff;
    const groupKeyDiff = pickerGroupKey(a).localeCompare(pickerGroupKey(b));
    if (groupKeyDiff !== 0) return groupKeyDiff;
    const sectionDiff = sectionRank(a) - sectionRank(b);
    if (sectionDiff !== 0) return sectionDiff;
    const orderDiff = (a.sortIndex ?? Infinity) - (b.sortIndex ?? Infinity);
    if (Number.isFinite(orderDiff) && orderDiff !== 0) return orderDiff;
    if (Number.isFinite(a.sortIndex ?? Infinity) !== Number.isFinite(b.sortIndex ?? Infinity)) {
      return Number.isFinite(a.sortIndex ?? Infinity) ? -1 : 1;
    }
    const labelDiff = collator.compare(a.label, b.label);
    return labelDiff !== 0 ? labelDiff : a.key.localeCompare(b.key);
  });
};
