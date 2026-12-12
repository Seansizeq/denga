export type AccountSection = 'bank' | 'cash' | 'crypto' | 'stocks' | 'debt';
export type AccountPickerGroup = 'bank' | 'cash' | 'crypto' | 'debt';

export type AccountPickerItem = {
  key: string;
  label: string;
  section: AccountSection;
  /** Своя група: рахунок стоїть під її назвою, між готівкою й криптою. */
  customGroup?: { name: string; sortIndex: number } | null;
  /** Місце в гаманці, яке людина виставила сама. Без нього — у кінець групи. */
  sortIndex?: number;
  /** Борг: «мені винні» стоять у гаманці окремим розділом перед «я винен». */
  debtDirection?: 'owed_to_me' | 'owed_by_me' | null;
};

const GROUP_ORDER: Record<AccountPickerGroup, number> = {
  bank: 0,
  cash: 1,
  crypto: 3,
  debt: 4,
};
/** Свої групи — після готівки, перед криптою. */
const CUSTOM_GROUP_ORDER = 2;

/**
 * Одна група списку збирає кілька розділів гаманця (крипта й акції, обидва
 * напрями боргу, картки й рахунки цілей). `sortIndex` лічиться в кожному
 * розділі окремо, тож без цього рангу розділи перемішалися б між собою.
 */
const walletSectionRank = (item: AccountPickerItem): number => {
  const section = item.section as string;
  if (section === 'stocks') return 1;
  if (section === 'debt') return item.debtDirection === 'owed_by_me' ? 1 : 0;
  return section === 'bank' || section === 'cash' || section === 'crypto' ? 0 : 1;
};

const groupRank = (item: AccountPickerItem): number =>
  item.customGroup ? CUSTOM_GROUP_ORDER : GROUP_ORDER[getAccountPickerGroup(item.section)];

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

export const sortAccountPickerItems = <T extends AccountPickerItem>(
  items: readonly T[],
  locale?: string,
): T[] => {
  const collator = new Intl.Collator(locale, { sensitivity: 'base', numeric: true });
  return [...items].sort((a, b) => {
    const groupDiff = groupRank(a) - groupRank(b);
    if (groupDiff !== 0) return groupDiff;
    if (a.customGroup && b.customGroup) {
      const customDiff = a.customGroup.sortIndex - b.customGroup.sortIndex
        || collator.compare(a.customGroup.name, b.customGroup.name);
      if (customDiff !== 0) return customDiff;
    }
    const sectionDiff = walletSectionRank(a) - walletSectionRank(b);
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
