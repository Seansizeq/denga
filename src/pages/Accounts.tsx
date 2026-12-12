import React, { useCallback, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowUpDown, Check, Plus } from 'lucide-react';
import AccountsSnapshot from '../components/ui/AccountsSnapshot';
import AccountEditSheet, {
  AccountSaveError,
  BalanceChangedError,
  type BalanceEdit,
  type EditableAccount,
} from '../components/ui/AccountEditSheet';
import DebtDetailSheet from '../components/ui/DebtDetailSheet';
import SectionPickerSheet, { type PickableSection } from '../components/ui/SectionPickerSheet';
import AccountGroupSheet from '../components/ui/AccountGroupSheet';
import {
  createAccountGroup,
  deleteAccountGroup,
  updateAccountGroup,
  type AccountGroupInput,
} from '../api/accountGroups';
import { resolveAccountGroup, splitByGroup, type AccountGroup } from '../utils/accountGroups';
import AssetRing from '../components/ui/AssetRing';
import RowSkeleton from '../components/ui/RowSkeleton';
import { usePortfolio } from '../context/PortfolioContext';
import { useTransactions } from '../context/TransactionContext';
import { useTranslation } from '../i18n/LanguageContext';
import { apiFetch } from '../api/client';
import { recordDebtMovement, type DebtMovementInput } from '../api/debts';
import { getTransactionAccountEffects } from '../utils/transactionUtils';
import { sanitizeAccountBadge } from '../utils/accountIcons';
import { isAccountClosed } from '../utils/accountClosing';
import {
  isCryptoDenomination,
  normalizeDenomination,
  type Denomination,
} from '../utils/denomination';
import { useDenominationRates } from '../hooks/useDenominationRates';
import { formatCurrency } from '../utils/formatters';
import { isMoneyHidden } from '../utils/moneyPrivacy';
import { moveItem } from '../utils/reorder';
import { defaultSectionOrder, orderSections } from '../utils/accountSections';
import { showAppAlert } from '../utils/notify';
import styles from './Accounts.module.css';

type PortfolioSection = 'bank' | 'cash' | 'crypto' | 'stocks' | 'debt' | 'goal';
type IconTone = 'bank' | 'cash' | 'crypto' | 'stocks' | 'debt' | 'goal' | 'neutral';
/** Секції, які користувач створює й редагує сам. Рахунок цілі веде сама ціль. */
type EditableSection = Exclude<PortfolioSection, 'goal'>;
type DebtDirection = 'owed_to_me' | 'owed_by_me';

type PortfolioAccountRow = {
  accountKey: string;
  section: PortfolioSection;
  sortIndex: number;
  name: string;
  primaryAmount: number;
  /** The unit the balance is counted in — fiat currency or crypto asset. */
  primaryCurrency: Denomination;
  subText: string | null;
  iconTone: IconTone;
  badge: string | null;
  iconKey: string | null;
  debtDirection: DebtDirection | null;
  debtInitialAmount: number | null;
  debtCreatedAt: string | null;
  /** Коли рахунок закрили; `null` — він ще в гаманці. */
  closedAt: string | null;
  /** Своя група, під якою рахунок стоїть у гаманці. */
  groupId: string | null;
};

const isPortfolioSection = (v: string): v is PortfolioSection =>
  ['bank', 'cash', 'crypto', 'stocks', 'debt', 'goal'].includes(v);

const parsePortfolioRow = (raw: unknown): PortfolioAccountRow | null => {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const accountKey = typeof r.accountKey === 'string' ? r.accountKey.trim() : '';
  const section = typeof r.section === 'string' ? r.section.trim() : '';
  if (!accountKey || !isPortfolioSection(section)) return null;
  const name = typeof r.name === 'string' ? r.name : '';
  const primaryAmount = Number(r.primaryAmount);
  const sortIndex = Number(r.sortIndex);
  if (!Number.isFinite(primaryAmount) || !Number.isFinite(sortIndex)) return null;
  const primaryCurrency = normalizeDenomination(
    typeof r.primaryCurrency === 'string' ? r.primaryCurrency : undefined,
  );
  const subText = typeof r.subText === 'string' ? r.subText : null;
  const debtDirectionRaw = typeof r.debtDirection === 'string' ? r.debtDirection : '';
  const debtDirection: DebtDirection | null =
    section === 'debt' ? (debtDirectionRaw === 'owed_by_me' ? 'owed_by_me' : 'owed_to_me') : null;
  const badge = typeof r.badge === 'string' ? r.badge : null;
  const debtInitialRaw = Number(r.debtInitialAmount);
  const debtInitialAmount = section === 'debt' && Number.isFinite(debtInitialRaw) ? debtInitialRaw : null;
  const debtCreatedAt = section === 'debt' && typeof r.debtCreatedAt === 'string' ? r.debtCreatedAt : null;
  const closedAt = isAccountClosed(r) ? String(r.closedAt).trim() : null;
  const iconKey = typeof r.iconKey === 'string' && r.iconKey.trim() ? r.iconKey.trim() : null;
  const groupId = typeof r.groupId === 'string' && r.groupId.trim() ? r.groupId.trim() : null;
  const iconRaw = typeof r.iconTone === 'string' ? r.iconTone.trim() : 'neutral';
  const iconTone: IconTone = ['bank', 'cash', 'crypto', 'stocks', 'debt', 'goal', 'neutral'].includes(iconRaw)
    ? (iconRaw as IconTone)
    : 'neutral';
  return {
    accountKey,
    section,
    sortIndex,
    name,
    primaryAmount,
    primaryCurrency,
    subText,
    iconTone,
    badge,
    iconKey,
    debtDirection,
    debtInitialAmount,
    debtCreatedAt,
    closedAt,
    groupId,
  };
};

/**
 * Рахунок цілі редагується через саму ціль, тож у форму рахунку він не потрапляє:
 * сервер такі правки все одно відхиляє (`GOAL_ACCOUNT_READONLY`).
 */
const mapPortfolioToEditable = (r: PortfolioAccountRow): EditableAccount | null => {
  if (r.section === 'goal') return null;
  return {
  accountKey: r.accountKey,
  section: r.section,
  sortIndex: r.sortIndex,
  name: r.name,
  primaryAmount: r.primaryAmount,
  primaryCurrency: r.primaryCurrency,
  subText: r.subText ?? '',
  iconTone: r.iconTone === 'goal' ? 'neutral' : r.iconTone,
  badge: r.badge ?? '',
  iconKey: r.iconKey ?? '',
  debtDirection: r.debtDirection ?? 'owed_to_me',
  closedAt: r.closedAt,
  groupId: r.groupId,
  };
};

const createEmptyAccount = (
  section: EditableSection,
  existing: readonly PortfolioAccountRow[],
  groupId: string | null = null,
): EditableAccount => {
  const maxSort = existing
    .filter((r) => r.section === section && (groupId === null || r.groupId === groupId))
    .reduce((max, r) => Math.max(max, r.sortIndex), 0);
  return {
    accountKey: '',
    section,
    sortIndex: maxSort + 10,
    name: '',
    primaryAmount: 0,
    primaryCurrency: 'UAH',
    subText: '',
    iconTone: section,
    badge: '',
    iconKey: '',
    debtDirection: section === 'debt' ? 'owed_to_me' : null,
    closedAt: null,
    groupId,
  };
};


const SECTION_COLORS: Record<string, string> = {
  bank: '#FF9F0A',
  cash: '#7C5CFF',
  crypto: '#4CA8FF',
  stocks: '#4CD97B',
  'debt-owed-to-me': '#FF5A63',
  'debt-owed-by-me': '#9490A0',
  goal: '#F7E34D',
};

/**
 * Гроші тут виглядають так само, як на решті екранів: та сама функція, той
 * самий символ валюти, локаль користувача. Раніше цей екран мав власний
 * формат (`5 983,8 UAH` під кільцем із `5 983,8 ₴`).
 */
const formatGroupAmount = (amount: number, currency: string, locale: string) => {
  const normalized = Number.isFinite(amount) ? amount : 0;
  // У прихованому режимі мінус теж мовчить — інакше видно, що група в боргах.
  const sign = !isMoneyHidden() && normalized < 0 ? '−' : '';
  return `${sign}${formatCurrency(Math.abs(normalized), locale, normalizeDenomination(currency))}`;
};

const Accounts: React.FC = () => {
  const navigate = useNavigate();
  const { t, locale, displayCurrency } = useTranslation();
  const { convert } = useDenominationRates();
  const { accounts, accountGroups, accountSectionOrder, accountsLoaded, refreshAccounts } = usePortfolio();
  const { transactions, refreshTransactions } = useTransactions();
  const [picking, setPicking] = useState(false);
  const [editing, setEditing] = useState<EditableAccount | null>(null);
  // Ключ, а не знімок рядка: після запису картка боргу бачить свіжий баланс.
  const [debtDetailKey, setDebtDetailKey] = useState<string | null>(null);
  // Шторка своєї групи: `null` — закрита, `{ group: null }` — нова група.
  const [groupSheet, setGroupSheet] = useState<{ group: AccountGroup | null } | null>(null);
  // Режим «Порядок»: стрілки замість відкриття рахунку. `moving` — крок ще
  // зберігається; наступний рахувався б від старого порядку, тож чекає.
  const [reordering, setReordering] = useState(false);
  const [moving, setMoving] = useState(false);

  const allAccounts = useMemo<readonly PortfolioAccountRow[]>(
    () => accounts.map(parsePortfolioRow).filter((r): r is PortfolioAccountRow => Boolean(r)),
    [accounts],
  );
  /**
   * Гаманець — це відкриті рахунки. Закриті не йдуть ні в каблучку, ні в
   * підсумки, ні в списки вибору — але й не зникають з очей: внизу в них свій розділ,
   * звідки рахунок можна відкрити назад.
   */
  const portfolio = useMemo<readonly PortfolioAccountRow[]>(
    () => allAccounts.filter((r) => !r.closedAt),
    [allAccounts],
  );
  const closedAccounts = useMemo<readonly PortfolioAccountRow[]>(
    () => allAccounts.filter((r) => Boolean(r.closedAt)),
    [allAccounts],
  );
  const debtDetail = useMemo(
    () =>
      debtDetailKey
        ? allAccounts.find((r) => r.accountKey === debtDetailKey && r.section === 'debt') ?? null
        : null,
    [allAccounts, debtDetailKey],
  );

  const handlePickSection = useCallback(
    (section: PickableSection) => setEditing(createEmptyAccount(section, portfolio)),
    [portfolio],
  );

  // Рахунки своїх груп стоять окремими розділами; у вбудованих — решта.
  const grouped = useMemo(() => splitByGroup(portfolio, accountGroups), [portfolio, accountGroups]);
  // Повний порядок розділів, зокрема порожніх: людина бачить лише непорожні,
  // але на сервер іде весь список, щоб порожні не губили свого місця.
  const sectionOrder = useMemo(
    () => orderSections(defaultSectionOrder(accountGroups), accountSectionOrder),
    [accountGroups, accountSectionOrder],
  );
  const groupsById = useMemo(() => new Map(accountGroups.map((g) => [g.id, g])), [accountGroups]);

  /** Новий рахунок у своїй групі — це звичайні гроші, тож тип у нього банківський. */
  const handlePickGroup = useCallback(
    (groupId: string) => setEditing(createEmptyAccount('bank', portfolio, groupId)),
    [portfolio],
  );

  const handleSaveGroup = useCallback(
    async (input: AccountGroupInput) => {
      const current = groupSheet?.group ?? null;
      if (current) {
        await updateAccountGroup(current.id, input);
        await refreshAccounts();
        setGroupSheet(null);
        return;
      }
      const created = await createAccountGroup(input);
      await refreshAccounts();
      setGroupSheet(null);
      // Групу заводять, щоб покласти в неї рахунок: форма відкривається одразу.
      setEditing(createEmptyAccount('bank', portfolio, created.id));
    },
    [groupSheet, portfolio, refreshAccounts],
  );

  const handleDeleteGroup = useCallback(async () => {
    const current = groupSheet?.group;
    if (!current) return;
    await deleteAccountGroup(current.id);
    await refreshAccounts();
    setGroupSheet(null);
  }, [groupSheet, refreshAccounts]);

  const groupAccountCount = useMemo(() => {
    const id = groupSheet?.group?.id;
    if (!id) return 0;
    return allAccounts.filter((r) => resolveAccountGroup(r, groupsById)?.id === id).length;
  }, [groupSheet, allAccounts, groupsById]);

  const sections = useMemo(() => {
    type Row = {
      id: string;
      name: string;
      amount: string;
      badge: string;
      subAmount?: string;
      iconTone: 'bank' | 'cash' | 'crypto' | 'stocks' | 'debt' | 'goal' | 'neutral';
      section: PortfolioSection;
      iconKey: string | null;
      cryptoSymbol: string | null;
    };

    const buildRows = (list: readonly PortfolioAccountRow[]) =>
      list
        .slice()
        .sort((a, b) => a.sortIndex - b.sortIndex || a.accountKey.localeCompare(b.accountKey))
        .map((r) => {
          // The balance is already counted in the unit the account holds, so
          // there is nothing to parse or re-derive here.
          const amount = formatGroupAmount(r.primaryAmount, r.primaryCurrency, locale);
          const converted = convert(r.primaryAmount, r.primaryCurrency, displayCurrency);
          const fxSub =
            r.primaryCurrency === displayCurrency
              ? ''
              : converted === null
                // A missing crypto price shows as a dash rather than a wrong figure.
                ? '—'
                : formatGroupAmount(converted, displayCurrency, locale);
          const subAmount = [r.subText?.trim() ?? '', fxSub].filter(Boolean).join(' · ') || undefined;
          const badge = isCryptoDenomination(r.primaryCurrency)
            ? r.primaryCurrency
            : sanitizeAccountBadge(r.badge ?? '', r.name);
          return {
            id: r.accountKey,
            name: r.name,
            amount,
            badge,
            subAmount,
            iconTone: r.iconTone,
            section: r.section,
            iconKey: r.iconKey,
            cryptoSymbol: isCryptoDenomination(r.primaryCurrency) ? r.primaryCurrency : null,
          } satisfies Row;
        });

    const inSection = (key: PortfolioSection, direction?: DebtDirection) =>
      grouped.ungrouped.filter((r) => r.section === key && (!direction || r.debtDirection === direction));
    const rowsFor = (key: PortfolioSection, direction?: DebtDirection) => buildRows(inSection(key, direction));
    const closedRows = buildRows(closedAccounts);

    const sumFiat = (list: readonly PortfolioAccountRow[]) => {
      if (!list.length) return formatGroupAmount(0, displayCurrency, locale);
      let priced = 0;
      const sumDisplay = list.reduce((a, r) => {
        // Unpriced crypto contributes nothing rather than a made-up number.
        const value = convert(r.primaryAmount, r.primaryCurrency, displayCurrency);
        if (value === null) return a;
        priced += 1;
        return a + value;
      }, 0);
      // Жодної відомої ціни — підсумок «0 ₴» був би вигадкою, як і в рядку.
      if (priced === 0) return '—';
      return formatGroupAmount(sumDisplay, displayCurrency, locale);
    };
    const sumSectionFiat = (key: PortfolioSection, direction?: DebtDirection) => sumFiat(inSection(key, direction));

    const groupSections = grouped.byGroup.map(({ group, rows }) => ({
      id: `group:${group.id}`,
      title: group.name,
      total: sumFiat(rows),
      variant: 'strip' as const,
      collapsible: true,
      defaultOpen: true,
      rows: buildRows(rows),
    }));

    const built = [
      {
        id: 'bank',
        title: t('balance', 'sectionBank'),
        total: sumSectionFiat('bank'),
        variant: 'strip' as const,
        collapsible: true,
        defaultOpen: true,
        rows: rowsFor('bank'),
      },
      {
        id: 'cash',
        title: t('balance', 'sectionCash'),
        total: sumSectionFiat('cash'),
        variant: 'strip' as const,
        collapsible: true,
        defaultOpen: true,
        rows: rowsFor('cash'),
      },
      ...groupSections,
      {
        id: 'crypto',
        title: t('balance', 'sectionCrypto'),
        total: sumSectionFiat('crypto'),
        variant: 'strip' as const,
        collapsible: true,
        defaultOpen: true,
        rows: rowsFor('crypto'),
      },
      {
        id: 'stocks',
        title: t('balance', 'sectionStocks'),
        total: sumSectionFiat('stocks'),
        variant: 'strip' as const,
        collapsible: true,
        defaultOpen: true,
        rows: rowsFor('stocks'),
      },
      {
        id: 'goal',
        title: t('balance', 'sectionGoals'),
        total: sumSectionFiat('goal'),
        variant: 'strip' as const,
        collapsible: true,
        defaultOpen: true,
        rows: rowsFor('goal'),
      },
      {
        id: 'debt-owed-to-me',
        title: t('balance', 'sectionDebtOwedToMe'),
        total: sumSectionFiat('debt', 'owed_to_me'),
        variant: 'strip' as const,
        collapsible: true,
        defaultOpen: true,
        rows: rowsFor('debt', 'owed_to_me'),
      },
      {
        id: 'debt-owed-by-me',
        title: t('balance', 'sectionDebtOwedByMe'),
        total: sumSectionFiat('debt', 'owed_by_me'),
        variant: 'strip' as const,
        collapsible: true,
        defaultOpen: true,
        rows: rowsFor('debt', 'owed_by_me'),
      },
      {
        // Закриті лежать окремо й згорнуті. Підсумку в них немає навмисно:
        // їхні залишки вже не рахуються в капіталі, і число поруч із рештою
        // розділів читалося б як гроші, які в ньому враховані.
        id: 'closed',
        title: t('balance', 'sectionClosed'),
        total: '',
        variant: 'strip' as const,
        collapsible: true,
        defaultOpen: false,
        rows: closedRows,
      },
    ];

    // Розділи — у порядку, який виставила людина; «Закриті» завжди внизу й не
    // рухаються: їх уже немає у виборі рахунку, а порядок серед них нічого б
    // не змінив.
    const rank = (id: string) => {
      const i = sectionOrder.indexOf(id);
      return i === -1 ? sectionOrder.length : i;
    };
    const open = built.filter((s) => s.id !== 'closed').sort((a, b) => rank(a.id) - rank(b.id));
    const visible = open.filter((s) => s.rows.length > 0).map((s) => s.id);
    return [
      ...open.map((section) => ({
        ...section,
        rowsReorderable: true,
        movable: { up: visible.indexOf(section.id) > 0, down: visible.indexOf(section.id) < visible.length - 1 },
      })),
      ...built.filter((s) => s.id === 'closed').map((section) => ({ ...section, rowsReorderable: false })),
    ];
  }, [grouped, closedAccounts, sectionOrder, t, convert, displayCurrency, locale]);

  const ringSegments = useMemo(() => {
    const sumRows = (list: readonly PortfolioAccountRow[]): number =>
      list.reduce((a, r) => a + (convert(r.primaryAmount, r.primaryCurrency, displayCurrency) ?? 0), 0);
    const sumNumeric = (key: PortfolioSection, direction?: DebtDirection): number =>
      sumRows(grouped.ungrouped.filter((r) => r.section === key && (!direction || r.debtDirection === direction)));
    const groupTotals = new Map(grouped.byGroup.map(({ group, rows }) => [`group:${group.id}`, { group, amount: sumRows(rows) }]));

    // Debts owed to me are a receivable asset and count toward the ring; debts I owe are
    // a liability and never contribute a slice (see the liability line rendered under the ring).
    const assetSections = sections.filter((s) => s.id !== 'debt-owed-by-me' && s.id !== 'closed');

    return assetSections
      .map((s) => ({
        id: s.id,
        label: s.title,
        amount: groupTotals.get(s.id)?.amount
          ?? (s.id === 'debt-owed-to-me' ? sumNumeric('debt', 'owed_to_me') : sumNumeric(s.id as PortfolioSection)),
        color: groupTotals.get(s.id)?.group.color ?? SECTION_COLORS[s.id] ?? '#8E8E93',
      }))
      // Без сортування за сумою: кільце йде в порядку розділів гаманця.
      .filter((s) => s.amount > 0);
  }, [grouped, sections, convert, displayCurrency]);

  const owedByMeTotal = useMemo(() => {
    return portfolio
      .filter((r) => r.section === 'debt' && r.debtDirection === 'owed_by_me')
      .reduce((a, r) => a + (convert(r.primaryAmount, r.primaryCurrency, displayCurrency) ?? 0), 0);
  }, [portfolio, convert, displayCurrency]);

  // Гроші боргу рухаються через банк і готівку в будь-якій валюті: іншу сервер
  // перерахує за курсом, а людина може вписати точну суму сама.
  // Порядок той самий, що й у гаманці: спершу картки, потім готівка.
  const cashAccounts = useMemo(
    () =>
      portfolio
        .filter((row) => row.section === 'bank' || row.section === 'cash')
        .slice()
        .sort(
          (a, b) =>
            Number(a.section === 'cash') - Number(b.section === 'cash')
            || a.sortIndex - b.sortIndex
            || a.name.localeCompare(b.name),
        ),
    [portfolio],
  );

  // Рахунки, по яких уже є операції: перемкнути їм знак «актив / зобовʼязання»
  // сервер не дасть, а форма має сказати це одразу, а не після «Зберегти».
  const accountsWithOperations = useMemo(() => {
    const keys = new Set<string>();
    for (const tx of transactions) {
      for (const effect of getTransactionAccountEffects(tx)) keys.add(effect.accountKey);
    }
    return keys;
  }, [transactions]);

  const handleRowPress = useCallback(
    (id: string) => {
      const row = allAccounts.find((r) => r.accountKey === id);
      if (!row) return;
      // Рахунок цілі не редагується як рахунок — ним керує сама ціль, тож тап
      // веде туди, а не в форму, яку сервер усе одно відхилив би.
      if (row.section === 'goal') {
        navigate('/goals');
        return;
      }
      // Закритий борг не приймає ні повернень, ні позик, тож картка руху тут
      // лише обіцяла б те, чого сервер не дозволить. Тап веде у форму — туди,
      // де рахунок відкривають назад.
      if (row.section === 'debt' && !row.closedAt) {
        setDebtDetailKey(row.accountKey);
      } else {
        setEditing(mapPortfolioToEditable(row));
      }
    },
    [allAccounts, navigate],
  );

  const handleDebtMovement = useCallback(
    async (accountKey: string, input: DebtMovementInput) => {
      await recordDebtMovement(accountKey, input);
      await refreshAccounts();
      await refreshTransactions();
    },
    [refreshAccounts, refreshTransactions],
  );

  const handleSaveAccount = useCallback(
    async (next: EditableAccount, balance: BalanceEdit) => {
      const isCreate = !next.accountKey.trim();
      const url = isCreate
        ? '/api/accounts'
        : `/api/accounts/${encodeURIComponent(next.accountKey)}`;
      const method = isCreate ? 'POST' : 'PUT';
      const res = await apiFetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: next.name,
          section: next.section,
          sortIndex: next.sortIndex,
          // Незмінений баланс не надсилається зовсім: інакше перейменування
          // повертало б число, яке форма бачила при відкритті, і губило б
          // операцію, що лягла на рахунок тим часом.
          ...(isCreate || balance.changed ? { primaryAmount: next.primaryAmount } : {}),
          ...(!isCreate && balance.changed ? { expectedPrimaryAmount: balance.expected } : {}),
          primaryCurrency: next.primaryCurrency,
          subText: next.subText,
          iconTone: next.iconTone,
          badge: next.badge,
          iconKey: (next.iconKey ?? '').trim() || null,
          debtDirection: next.section === 'debt' ? next.debtDirection : null,
          // Група їде лише змінена: без поля сервер лишає ту, що є. Інакше форма
          // зі старим кешем груп могла б тихо вийняти рахунок із групи.
          ...(isCreate || (next.groupId ?? null) !== (editing?.groupId ?? null)
            ? { groupId: next.groupId ?? null }
            : {}),
          // Новий борг може одразу забрати гроші з картки (чи покласти на неї).
          ...(isCreate && next.section === 'debt' && next.fundingAccountKey
            ? { fundingAccountKey: next.fundingAccountKey }
            : {}),
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { code?: string; currentAmount?: unknown } | null;
        const currentAmount = Number(body?.currentAmount);
        if (res.status === 409 && body?.code === 'ACCOUNT_BALANCE_CHANGED' && Number.isFinite(currentAmount)) {
          // Список за формою теж має показати свіжий баланс.
          await refreshAccounts();
          throw new BalanceChangedError(currentAmount);
        }
        // Групи вже немає: гаманець має перестати її пропонувати.
        if (body?.code === 'ACCOUNT_GROUP_NOT_FOUND') await refreshAccounts();
        throw new AccountSaveError(typeof body?.code === 'string' ? body.code : '');
      }
      await refreshAccounts();
      // Борг із рахунком грошей записав і переказ — історія має його показати.
      if (isCreate && next.section === 'debt' && next.fundingAccountKey) await refreshTransactions();
    },
    [editing, refreshAccounts, refreshTransactions],
  );

  const handleDeleteAccount = useCallback(
    async (accountKey: string) => {
      const key = accountKey.trim();
      if (!key) return;
      const res = await apiFetch(`/api/accounts/${encodeURIComponent(key)}`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        // Причина відмови важить: «по рахунку є операції» — це не збій, а
        // вказівка закрити рахунок замість того, щоб видаляти.
        const body = (await res.json().catch(() => null)) as { code?: string } | null;
        throw new AccountSaveError(typeof body?.code === 'string' ? body.code : '');
      }
      await refreshAccounts();
    },
    [refreshAccounts],
  );

  /**
   * Закриття рахунку відвʼязує від нього картку банку, підписки й шаблони,
   * тож після нього свіжого списку потребує не лише гаманець.
   */
  const sendOrder = useCallback(
    async (url: string, body: Record<string, string[]>) => {
      setMoving(true);
      try {
        const res = await apiFetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        if (!res.ok) throw new Error(`reorder ${res.status}`);
      } catch {
        showAppAlert(t('balance', 'reorderFailed'));
      } finally {
        // І після відмови: свіжий порядок з сервера прибирає те, що встигло
        // розійтися з екраном.
        await refreshAccounts().catch(() => undefined);
        setMoving(false);
      }
    },
    [refreshAccounts, t],
  );

  // Крок у межах того розділу, який людина бачить: вбудованого чи своєї групи.
  const handleMoveRow = useCallback(
    (sectionId: string, rowId: string, delta: -1 | 1) => {
      if (moving) return;
      const keys = sections.find((s) => s.id === sectionId)?.rows.map((r) => r.id) ?? [];
      const next = moveItem(keys, keys.indexOf(rowId), delta);
      if (next) void sendOrder('/api/accounts/reorder', { keys: next });
    },
    [moving, sections, sendOrder],
  );

  const handleMoveSection = useCallback(
    (sectionId: string, delta: -1 | 1) => {
      if (moving) return;
      // Сусід — розділ, який людина бачить поруч. Порожніх не видно, тож вони
      // лишаються на своїх місцях у повному списку, а міняються лише ці двоє.
      const visible = sections.filter((s) => s.id !== 'closed' && s.rows.length > 0).map((s) => s.id);
      const neighbour = visible[visible.indexOf(sectionId) + delta];
      if (!visible.includes(sectionId) || neighbour === undefined) return;
      const next = [...sectionOrder];
      const from = next.indexOf(sectionId);
      const to = next.indexOf(neighbour);
      if (from === -1 || to === -1) return;
      [next[from], next[to]] = [next[to], next[from]];
      void sendOrder('/api/account-sections/reorder', { ids: next });
    },
    [moving, sections, sectionOrder, sendOrder],
  );

  const handleSetAccountClosed = useCallback(
    async (accountKey: string, closed: boolean) => {
      const key = accountKey.trim();
      if (!key) return;
      const res = await apiFetch(
        `/api/accounts/${encodeURIComponent(key)}/${closed ? 'close' : 'reopen'}`,
        { method: 'POST' },
      );
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { code?: string } | null;
        throw new AccountSaveError(typeof body?.code === 'string' ? body.code : '');
      }
      await refreshAccounts();
    },
    [refreshAccounts],
  );

  return (
    <div className={styles.container}>
      <div className={styles.content}>
        <h1 className={styles.title}>{t('balance', 'moneySources')}</h1>
        <div className={styles.actions}>
          <button
            type="button"
            className={styles.addButton}
            onClick={() => setPicking(true)}
            aria-label={t('balance', 'accountsAdd')}
          >
            <Plus size={18} strokeWidth={2.6} />
            <span>{t('balance', 'accountsAdd')}</span>
          </button>
          {portfolio.length > 0 ? (
            <button
              type="button"
              className={`${styles.addButton} ${styles.orderButton}`}
              onClick={() => setReordering((v) => !v)}
              aria-pressed={reordering}
            >
              {reordering ? <Check size={18} strokeWidth={2.6} /> : <ArrowUpDown size={18} strokeWidth={2.4} />}
              <span>{t('balance', reordering ? 'reorderDone' : 'reorderStart')}</span>
            </button>
          ) : null}
        </div>
        {portfolio.length === 0 && !accountsLoaded ? (
          // Поки не прийшла перша відповідь, «рахунків немає» було б брехнею.
          <RowSkeleton count={4} />
        ) : portfolio.length === 0 ? (
          <div className={styles.emptyState}>
            <p className={styles.emptyTitle}>{t('balance', 'accountsEmptyTitle')}</p>
            <p className={styles.emptyHint}>{t('balance', 'accountsEmptyHint')}</p>
          </div>
        ) : (
          <>
            {ringSegments.length > 0 && (
              <AssetRing segments={ringSegments} />
            )}
            {owedByMeTotal > 0 && (
              <p className={styles.liabilityLine}>
                {t('balance', 'liabilityLineLabel')}: {formatGroupAmount(owedByMeTotal, displayCurrency, locale)}
              </p>
            )}
            <AccountsSnapshot
              sections={sections.filter((s) => s.rows.length > 0)}
              onRowPress={handleRowPress}
              reordering={reordering}
              onMoveRow={handleMoveRow}
              onMoveSection={handleMoveSection}
              moveDisabled={moving}
            />
          </>
        )}
        <div className={styles.spacer} />
      </div>
      <SectionPickerSheet
        open={picking}
        onClose={() => setPicking(false)}
        onSelect={handlePickSection}
        groups={accountGroups}
        onSelectGroup={handlePickGroup}
        onCreateGroup={() => setGroupSheet({ group: null })}
        onEditGroup={(group) => setGroupSheet({ group })}
      />
      {groupSheet ? (
        <AccountGroupSheet
          key={groupSheet.group?.id ?? 'new'}
          group={groupSheet.group}
          accountCount={groupAccountCount}
          onClose={() => setGroupSheet(null)}
          onSave={handleSaveGroup}
          onDelete={groupSheet.group ? handleDeleteGroup : undefined}
        />
      ) : null}
      {debtDetail ? (
        <DebtDetailSheet
          key={debtDetail.accountKey}
          account={debtDetail}
          paymentAccounts={cashAccounts}
          onClose={() => setDebtDetailKey(null)}
          onMovement={handleDebtMovement}
          onEdit={() => {
            setEditing(mapPortfolioToEditable(debtDetail));
            setDebtDetailKey(null);
          }}
        />
      ) : null}
      {editing ? (
        <AccountEditSheet
          key={editing.accountKey}
          initial={editing}
          groups={accountGroups}
          fundingAccounts={cashAccounts}
          hasOperations={Boolean(editing.accountKey) && accountsWithOperations.has(editing.accountKey.toLowerCase())}
          onClose={() => setEditing(null)}
          onSave={handleSaveAccount}
          onDelete={handleDeleteAccount}
          onSetClosed={handleSetAccountClosed}
        />
      ) : null}
    </div>
  );
};

export default Accounts;
