import { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import { useTransactions } from '../context/TransactionContext';
import { usePortfolio } from '../context/PortfolioContext';
import CategoryChips from '../components/ui/CategoryChips';
import CategoryPickerSheet from '../components/ui/CategoryPickerSheet';
import OptionPickerSheet from '../components/ui/OptionPickerSheet';
import { AccountRowAvatar, type RowIconTone } from '../components/ui/AccountRowAvatar';
import { getCustomCategoryData, CATEGORIES } from '../constants/categories';
import { useTranslation } from '../i18n/LanguageContext';
import type { CategoryKey } from '../i18n/translations';
import type { TransactionType } from '../types';
import {
  getAccountSlugFromNote,
  getTransactionAccountKey,
  stripAccountFromNote,
} from '../utils/transactionAccount';
import { SUPPORTED_CURRENCIES } from '../utils/currency';
import {
  formatAmountForInput,
  formatDenominationAmount,
  isCryptoDenomination,
  isFiatDenomination,
  normalizeDenomination,
  denominationPrecision,
  type Denomination,
} from '../utils/denomination';
import { isAccountClosed } from '../utils/accountClosing';
import { useDenominationRates } from '../hooks/useDenominationRates';
import { useCategoryCatalog } from '../hooks/useCategoryCatalog';
import { useExpenseTemplates, type ExpenseTemplate } from '../hooks/useExpenseTemplates';
import { usePaymentAccountOptions } from '../hooks/usePaymentAccountOptions';
import { useMissingFields } from '../hooks/useMissingFields';
import { hapticResult } from '../utils/notify';
import { localIsoDate } from '../utils/dateRanges';
import { useGoBack } from '../hooks/useGoBack';
import {
  hasPrefillParams,
  loadAddTransactionDefaults,
  saveAddTransactionDefaults,
} from '../utils/addTransactionDefaults';
import { resolveCategoryForTypeChange } from '../utils/categoryForType';
import { pickFrequentCategories } from '../utils/frequentCategories';
import { resolveDebtMovementAmounts } from '../utils/debtMovement';
import { formatCurrency } from '../utils/formatters';
import { DebtRequestError, recordDebtMovement } from '../api/debts';
import ExpenseTemplateBar from '../components/ExpenseTemplateBar';
import {
  getAccountPickerGroup,
  inferAccountSectionFromKey,
  sortAccountPickerItems,
  type AccountPickerGroup,
  type AccountSection,
} from '../utils/accountPicker';
import styles from './AddTransaction.module.css';

/**
 * День операції за годинником людини — той самий, під яким її показує історія.
 * `slice(0, 10)` брав день за UTC: покупка з банку о 01:30 за Києвом
 * відкривалась у формі вчорашньою і при збереженні туди й переїжджала.
 */
const localDayOf = (iso: string | undefined): string | null => {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : localIsoDate(d);
};

const AddTransaction: React.FC = () => {
  const navigate = useNavigate();
  const goBack = useGoBack('/');
  const { transactions, addTransaction, updateTransaction, isBootstrapping, refreshTransactions } = useTransactions();
  const { t, language, locale, displayCurrency } = useTranslation();
  const [searchParams] = useSearchParams();
  const checkMissing = useMissingFields();
  const {
    templates,
    saveTemplate,
    deleteTemplate,
    error: templateError,
  } = useExpenseTemplates();
  const editId = searchParams.get('edit')?.trim() ?? '';
  const editingTransaction = editId ? transactions.find((tx) => tx.id === editId) : undefined;
  const isEditing = Boolean(editId);

  const initialType: TransactionType =
    editingTransaction?.type
    ?? (searchParams.get('type') === 'income'
      ? 'income'
      : searchParams.get('type') === 'transfer'
        ? 'transfer'
        : 'expense');

  const prefillAmountRaw = !isEditing ? searchParams.get('amount')?.trim() ?? '' : '';
  const prefillCurrencyRaw = !isEditing ? searchParams.get('currency') ?? '' : '';
  const prefillCategoryRaw = !isEditing ? searchParams.get('categoryId')?.trim() ?? '' : '';
  const prefillDateRaw = !isEditing ? searchParams.get('date')?.trim() ?? '' : '';
  const prefillNoteRaw = !isEditing ? (searchParams.get('note') ?? '').slice(0, 120) : '';
  const prefillAccountRaw = !isEditing ? searchParams.get('account')?.trim().toLowerCase() ?? '' : '';

  const initialPaymentAccount = (() => {
    if (editingTransaction) return getTransactionAccountKey(editingTransaction) ?? '';
    if (prefillAccountRaw) return prefillAccountRaw;
    return getAccountSlugFromNote(prefillNoteRaw) ?? '';
  })();

  const [amount, setAmount] = useState(() => {
    if (editingTransaction)
      return formatAmountForInput(editingTransaction.amount, normalizeDenomination(editingTransaction.currency));
    if (prefillAmountRaw) {
      const parsed = Number(prefillAmountRaw.replace(',', '.'));
      if (Number.isFinite(parsed) && parsed > 0) return String(parsed);
    }
    return '';
  });
  const [currency, setCurrency] = useState<Denomination>(() => {
    if (editingTransaction) return normalizeDenomination(editingTransaction.currency);
    if (prefillCurrencyRaw) return normalizeDenomination(prefillCurrencyRaw);
    // Nothing dictates the unit yet, so the app's own currency does — the one
    // every figure on screen is already counted in, not a hardcoded hryvnia.
    return normalizeDenomination(displayCurrency);
  });
  const [type, setType] = useState<TransactionType>(initialType);
  const [date, setDate] = useState(() => {
    const fromEdit = localDayOf(editingTransaction?.date);
    if (fromEdit) return fromEdit;
    if (prefillDateRaw && /^\d{4}-\d{2}-\d{2}$/.test(prefillDateRaw)) return prefillDateRaw;
    return localIsoDate();
  });
  const [categoryId, setCategoryId] = useState(() => {
    if (editingTransaction) return editingTransaction.categoryId;
    if (prefillCategoryRaw) return prefillCategoryRaw;
    if (initialType === 'income') return 'salary';
    if (initialType === 'transfer') return 'transfer';
    return 'food';
  });
  const [note, setNote] = useState(() => {
    if (editingTransaction) return stripAccountFromNote(editingTransaction.note ?? '');
    if (prefillNoteRaw) return stripAccountFromNote(prefillNoteRaw);
    return '';
  });
  const [paymentAccount, setPaymentAccount] = useState<string>(initialPaymentAccount);
  const [accountSheetOpen, setAccountSheetOpen] = useState(false);
  const [categorySheetOpen, setCategorySheetOpen] = useState(false);
  const [transferAccountSheet, setTransferAccountSheet] = useState<'from' | 'to' | null>(null);
  const [saveError, setSaveError] = useState('');
  // Борг для «Повернення боргу»: `null` — людина ще не вибирала (тоді єдиний
  // борг підставляється сам), '' — свідомо «без боргу».
  const [debtChoice, setDebtChoice] = useState<string | null>(null);
  const [debtSheetOpen, setDebtSheetOpen] = useState(false);
  const hydratedEditRef = useRef<string>('');
  // Names, icons, colors and order all come from Settings → Categories; this
  // screen only picks one.
  const { categories: categoryOptions, customs: customCategories } = useCategoryCatalog(
    type === 'income' ? 'income' : 'expense',
  );
  const { accounts: rawAccounts, refreshAccounts } = usePortfolio();
  const { convert, rateBetween } = useDenominationRates();
  const portfolioAccounts = useMemo<Array<{ key: string; name: string; currency: Denomination }>>(
    () => {
      const list: Array<{ key: string; name: string; currency: Denomination }> = [];
      for (const row of rawAccounts) {
        if (!row || typeof row !== 'object') continue;
        const r = row as Record<string, unknown>;
        const key = String(r.accountKey ?? '').trim().toLowerCase();
        if (!key) continue;
        // Закритий рахунок нових операцій не приймає — сервер однаково відмовить.
        if (isAccountClosed(r)) continue;
        const name = String(r.name ?? r.accountKey ?? '').trim().slice(0, 40);
        list.push({
          key,
          name: name || key,
          // The unit this account holds — may be a crypto asset, so never
          // squeeze it through normalizeCurrency.
          currency: normalizeDenomination(typeof r.primaryCurrency === 'string' ? r.primaryCurrency : undefined),
        });
      }
      list.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
      return list;
    },
    [rawAccounts],
  );

  // The account no longer dictates the unit, and it dictates it for nobody: a
  // card, a cash box and a token wallet all behave the same. The figure stays
  // in whatever the app counts in, and the server settles the difference at the
  // day's rate, so the account is moved by the converted sum.
  const paymentAccountDenomination = useMemo<Denomination | null>(
    () => portfolioAccounts.find((account) => account.key === paymentAccount)?.currency ?? null,
    [portfolioAccounts, paymentAccount],
  );
  // Editing keeps the unit the operation was recorded in until the user picks an
  // account themselves: fixing a typo in a note must not silently restate a
  // stored 500 ₴ expense as 500 zł because the card behind it is Polish.
  const [currencyFollowsAccount, setCurrencyFollowsAccount] = useState(!isEditing);
  const accountDenomination = currencyFollowsAccount ? paymentAccountDenomination : null;

  useEffect(() => {
    // A token amount is the one thing that cannot simply follow to another
    // account: 0.4 of a position means a different asset on each wallet, not a
    // different price. Anything counted in money stays exactly as typed.
    if (accountDenomination) {
      setCurrency((current) => (isCryptoDenomination(current) ? accountDenomination : current));
    }
  }, [accountDenomination]);

  // The picker offers the currencies an amount can be typed in; a crypto unit
  // is not one of them, and only ever appears on a record already written in it.
  const currencyEditable = isFiatDenomination(currency);

  // Icon tone / section / iconKey per account, so the picker can show avatars
  // matching the rest of the app instead of a bare text list.
  const accountMetaByKey = useMemo(() => {
    const map = new Map<
      string,
      {
        iconTone: RowIconTone;
        section: AccountSection;
        iconKey: string | null;
        name: string;
        debtDirection: 'owed_to_me' | 'owed_by_me' | null;
      }
    >();
    for (const row of rawAccounts) {
      if (!row || typeof row !== 'object') continue;
      const r = row as Record<string, unknown>;
      const key = String(r.accountKey ?? '').trim().toLowerCase();
      if (!key) continue;
      const sectionRaw = typeof r.section === 'string' ? r.section.trim() : '';
      const section = (['bank', 'cash', 'crypto', 'stocks', 'debt', 'goal'] as const).includes(sectionRaw as AccountSection)
        ? (sectionRaw as AccountSection)
        : 'bank';
      const toneRaw = typeof r.iconTone === 'string' ? r.iconTone.trim() : '';
      const iconTone = (['bank', 'cash', 'crypto', 'stocks', 'debt', 'goal', 'neutral'] as const).includes(toneRaw as RowIconTone)
        ? (toneRaw as RowIconTone)
        : section;
      const iconKey = typeof r.iconKey === 'string' && r.iconKey.trim() ? r.iconKey.trim() : null;
      const name = String(r.name ?? key).trim();
      const debtDirection =
        section === 'debt' ? (r.debtDirection === 'owed_by_me' ? 'owed_by_me' : 'owed_to_me') : null;
      map.set(key, { iconTone, section, iconKey, name, debtDirection });
    }
    return map;
  }, [rawAccounts]);

  // Борги, які можна закрити поверненням: мені винні й ще не все повернули.
  const repayableDebts = useMemo(() => {
    const list: Array<{ key: string; name: string; currency: Denomination; balance: number }> = [];
    for (const row of rawAccounts) {
      if (!row || typeof row !== 'object') continue;
      const r = row as Record<string, unknown>;
      const balance = Number(r.primaryAmount);
      if (r.section !== 'debt' || r.debtDirection === 'owed_by_me' || !(balance > 0)) continue;
      const key = String(r.accountKey ?? '').trim().toLowerCase();
      if (!key) continue;
      list.push({
        key,
        name: String(r.name ?? key).trim() || key,
        currency: normalizeDenomination(typeof r.primaryCurrency === 'string' ? r.primaryCurrency : undefined),
        balance,
      });
    }
    return list;
  }, [rawAccounts]);

  // «Повернення боргу» без прив'язки — це дохід, що роздуває статистику, а борг
  // лишається як був. З боргом воно стає переказом із боргу на рахунок — так
  // само, як кнопка в картці боргу.
  const offersDebtLink = !isEditing && type === 'income' && categoryId === 'debt_return' && repayableDebts.length > 0;
  const linkedDebtKey = debtChoice ?? (repayableDebts.length === 1 ? repayableDebts[0].key : '');
  const linkedDebt = offersDebtLink ? repayableDebts.find((debt) => debt.key === linkedDebtKey) ?? null : null;
  // Записи руху боргу веде картка боргу; звичайна правка їх не змінює (сервер: DEBT_EVENT_MANAGED).
  const managedByDebt = isEditing && Boolean(editingTransaction?.debtEventId);

  // Дохід чи витрата на самому борговому рахунку рухає борг — і людина має
  // бачити, в який бік, ще до збереження.
  const paymentAccountMeta = type !== 'transfer' && paymentAccount ? accountMetaByKey.get(paymentAccount) : undefined;
  const debtEffectHint =
    paymentAccountMeta?.section === 'debt'
      ? t(
          'balance',
          (type === 'income') !== (paymentAccountMeta.debtDirection === 'owed_by_me') ? 'debtWillGrow' : 'debtWillShrink',
        ).replace('{name}', paymentAccountMeta.name)
      : '';

  const renderAccountAvatar = useCallback(
    (key: string) => {
      if (!key) return undefined;
      const meta = accountMetaByKey.get(key);
      const section: AccountSection = meta?.section ?? inferAccountSectionFromKey(key);
      const tone: RowIconTone = meta?.iconTone ?? section;
      return (
        <AccountRowAvatar
          accountKey={key}
          iconTone={tone}
          section={section}
          iconKey={meta?.iconKey ?? null}
          glyphSize={19}
        />
      );
    },
    [accountMetaByKey],
  );
  const [transferFromAccountKey, setTransferFromAccountKey] = useState(() => editingTransaction?.fromAccountKey ?? '');
  const [transferToAccountKey, setTransferToAccountKey] = useState(() => editingTransaction?.toAccountKey ?? '');
  const [transferToAmount, setTransferToAmount] = useState(() => {
    if (editingTransaction?.transferToAmount && editingTransaction.transferToAmount > 0) {
      return formatAmountForInput(
        editingTransaction.transferToAmount,
        normalizeDenomination(editingTransaction.transferToCurrency ?? editingTransaction.currency),
      );
    }
    if (editingTransaction?.type === 'transfer')
      return formatAmountForInput(editingTransaction.amount, normalizeDenomination(editingTransaction.currency));
    return '';
  });
  // True once the user edits the destination amount by hand, so a suggested
  // rate never overwrites the figure they actually received.
  const [transferToAmountTouched, setTransferToAmountTouched] = useState(
    () => Boolean(editingTransaction?.type === 'transfer' && editingTransaction?.transferToAmount),
  );

  const { allowedPaymentKeys, paymentChipOptions } = usePaymentAccountOptions(
    portfolioAccounts,
    language,
    paymentAccount,
  );

  // Ті самі заголовки, що й у гаманці, щоб розділи збігалися.
  const accountGroupLabels = useMemo<Record<AccountPickerGroup, string>>(() => ({
    bank: t('balance', 'sectionBank'),
    cash: t('balance', 'sectionCash'),
    crypto: t('balance', 'sectionCrypto'),
    debt: t('balance', 'sectionDebt'),
  }), [t]);

  const paymentAccountPickerItems = useMemo(
    () => sortAccountPickerItems(
      paymentChipOptions.map(({ key, label }) => ({
        key,
        label,
        section: accountMetaByKey.get(key)?.section ?? inferAccountSectionFromKey(key),
      })),
      language,
    ),
    [paymentChipOptions, accountMetaByKey, language],
  );

  const transferAccountPickerItems = useMemo(
    () => sortAccountPickerItems(
      portfolioAccounts.map((account) => ({
        ...account,
        label: account.name,
        section: accountMetaByKey.get(account.key)?.section ?? inferAccountSectionFromKey(account.key),
      })),
      language,
    ),
    [portfolioAccounts, accountMetaByKey, language],
  );

  const editNotFound = isEditing && !isBootstrapping && !editingTransaction;
  const customCategoryIds = useMemo(() => customCategories.map((c) => c.id), [customCategories]);
  // Чіпи у формі: найчастіші категорії цього типу, вибрана — завжди серед них.
  const frequentCategories = useMemo(() => {
    if (type === 'transfer') return [];
    const ids = pickFrequentCategories(
      transactions,
      type === 'income' ? 'income' : 'expense',
      categoryOptions.map((c) => c.id),
      categoryId,
    );
    return ids
      .map((id) => categoryOptions.find((c) => c.id === id))
      .filter((c): c is NonNullable<typeof c> => Boolean(c));
  }, [transactions, type, categoryOptions, categoryId]);

  const transferFromAccount = useMemo(
    () => portfolioAccounts.find((account) => account.key === transferFromAccountKey) ?? null,
    [portfolioAccounts, transferFromAccountKey]
  );
  const transferToAccount = useMemo(
    () => portfolioAccounts.find((account) => account.key === transferToAccountKey) ?? null,
    [portfolioAccounts, transferToAccountKey]
  );
  // A transfer is always denominated by its accounts: you move what the source
  // account holds, and it lands as what the destination account holds.
  const transferFromDenomination: Denomination = transferFromAccount?.currency ?? normalizeDenomination(currency);
  const transferToDenomination: Denomination =
    transferToAccount?.currency ?? transferFromAccount?.currency ?? normalizeDenomination(currency);
  const transferUsesExchange = transferFromDenomination !== transferToDenomination;

  const transferSuggestedRate = useMemo(
    () => (transferUsesExchange ? rateBetween(transferFromDenomination, transferToDenomination) : null),
    [transferUsesExchange, rateBetween, transferFromDenomination, transferToDenomination],
  );

  useEffect(() => {
    if (!editId) {
      hydratedEditRef.current = '';
      return;
    }
    if (hydratedEditRef.current === editId) return;
    const tx = transactions.find((x) => x.id === editId);
    if (!tx) return;
    hydratedEditRef.current = editId;
    setAmount(formatAmountForInput(tx.amount, normalizeDenomination(tx.currency)));
    setCurrency(normalizeDenomination(tx.currency));
    setType(tx.type);
    setDate(localDayOf(tx.date) ?? tx.date.slice(0, 10));
    setCategoryId(tx.categoryId);
    setPaymentAccount(getTransactionAccountKey(tx) ?? '');
    setTransferFromAccountKey(tx.fromAccountKey ?? '');
    setTransferToAccountKey(tx.toAccountKey ?? '');
    setTransferToAmount(
      tx.transferToAmount && tx.transferToAmount > 0
        ? formatAmountForInput(
            tx.transferToAmount,
            normalizeDenomination(tx.transferToCurrency ?? tx.currency),
          )
        : tx.type === 'transfer'
          ? formatAmountForInput(tx.amount, normalizeDenomination(tx.currency))
          : ''
    );
    // An existing transfer already carries the figure that actually landed.
    setTransferToAmountTouched(Boolean(tx.type === 'transfer' && tx.transferToAmount));
    setNote(stripAccountFromNote(tx.note ?? ''));
  }, [editId, transactions]);

  useEffect(() => {
    if (isEditing || hasPrefillParams(searchParams, isEditing)) return;
    const defaults = loadAddTransactionDefaults();
    if (!defaults) return;
    // The unit is not remembered here any more: it comes from the account, and
    // failing that from the app's currency. A stored one could only shadow both.
    if (defaults.paymentAccount) setPaymentAccount(defaults.paymentAccount);
    if (defaults.type && defaults.type !== 'transfer') setType(defaults.type);
    if (defaults.categoryId && defaults.type && defaults.type !== 'transfer') {
      setCategoryId(defaults.categoryId);
    }
  }, [isEditing, searchParams]);

  useEffect(() => {
    if (type !== 'transfer' || portfolioAccounts.length === 0) return;
    const resolvedFromKey = transferFromAccountKey || portfolioAccounts[0].key;
    if (!transferFromAccountKey) {
      setTransferFromAccountKey(resolvedFromKey);
    }
    if (!transferToAccountKey) {
      const fallback = portfolioAccounts.find((a) => a.key !== resolvedFromKey) ?? null;
      if (fallback) setTransferToAccountKey(fallback.key);
    }
  }, [type, portfolioAccounts, transferFromAccountKey, transferToAccountKey]);

  // Same denomination on both sides: the amount that leaves is the amount that
  // arrives, so the destination field mirrors the source and stays read-only.
  useEffect(() => {
    if (type !== 'transfer' || transferUsesExchange) return;
    setTransferToAmount(amount || '');
    setTransferToAmountTouched(false);
  }, [type, transferUsesExchange, amount]);

  // Different denominations: suggest the destination amount from the current
  // rate, but only until the user types their own figure.
  useEffect(() => {
    if (type !== 'transfer' || !transferUsesExchange || transferToAmountTouched) return;
    const parsedAmount = parseFloat(amount.replace(',', '.'));
    if (!(parsedAmount > 0) || transferSuggestedRate === null) {
      setTransferToAmount('');
      return;
    }
    setTransferToAmount(
      formatAmountForInput(parsedAmount * transferSuggestedRate, transferToDenomination),
    );
  }, [
    type,
    transferUsesExchange,
    transferToAmountTouched,
    amount,
    transferSuggestedRate,
    transferToDenomination,
  ]);

  const handleTypeChange = useCallback(
    (newType: TransactionType) => {
      setType(newType);
      setCategorySheetOpen(false);
      setCategoryId((current) =>
        resolveCategoryForTypeChange(current, newType, customCategoryIds),
      );
    },
    [customCategoryIds],
  );

  const getCategoryDisplayName = useCallback(
    (id: string): string => {
      if (!id) return '';
      const fromCatalog = categoryOptions.find((c) => c.id === id);
      if (fromCatalog) return fromCatalog.name;
      // A transfer, or a category of the other type: not in this catalog.
      const customData = getCustomCategoryData(id);
      if (customData) return customData.name;
      const builtIn = CATEGORIES.find((c) => c.id === id);
      if (builtIn) return t('categories', id as CategoryKey);
      return id;
    },
    [categoryOptions, t],
  );

  /**
   * What the account will really move by when the amount is counted in another
   * unit — the zloty price of a Warsaw receipt paid with a hryvnia card.
   *
   * The server settles that difference at the day's rate whatever we show, so
   * the line is not a second calculation: it is the only place the person can
   * see the number before agreeing to it.
   */
  const accountConversionHint = useMemo(() => {
    if (type === 'transfer') return null;
    if (!paymentAccountDenomination || paymentAccountDenomination === currency) return null;
    const value = parseFloat(amount.replace(',', '.'));
    if (!Number.isFinite(value) || value <= 0) return null;
    const converted = convert(value, currency, paymentAccountDenomination);
    // A missing crypto price must read as nothing at all, never as zero.
    if (converted === null) return null;
    return `${t('addTx', type === 'income' ? 'creditedToAccount' : 'chargedFromAccount')} ≈ ${formatDenominationAmount(
      converted,
      paymentAccountDenomination,
      locale,
    )}`;
  }, [type, paymentAccountDenomination, currency, amount, convert, locale, t]);

  const accountDisplayLabel = useMemo(() => {
    if (!paymentAccount) return t('addTx', 'paymentAccountNone');
    return paymentChipOptions.find((o) => o.key === paymentAccount)?.label ?? paymentAccount;
  }, [paymentAccount, paymentChipOptions, t]);

  // Те саме правило, що позначає рядок у списку: форма показує, що саме
  // лишилось дозаповнити. Зберегти можна й так — це підказка, а не замок.
  const missing = checkMissing({
    type,
    categoryId,
    accountKey: paymentAccount,
    note: '',
    fromAccountKey: transferFromAccountKey,
    toAccountKey: transferToAccountKey,
  });

  /** Повернення боргу, привʼязане до боргу: переказ із боргу на рахунок. */
  const saveDebtRepayment = async (typedAmount: number, accountKey: string | null, cleanNote: string) => {
    if (!linkedDebt) return;
    const paymentMeta = accountKey ? accountMetaByKey.get(accountKey) : undefined;
    const paymentCurrency = portfolioAccounts.find((account) => account.key === accountKey)?.currency;
    if (!accountKey || !paymentCurrency || (paymentMeta?.section !== 'bank' && paymentMeta?.section !== 'cash')) {
      hapticResult('error');
      setSaveError(t('balance', 'debtPickerNeedsAccount'));
      return;
    }
    const amounts = resolveDebtMovementAmounts({
      amount: typedAmount,
      currency,
      debtCurrency: linkedDebt.currency,
      paymentCurrency,
      convert,
    });
    if (!amounts) {
      hapticResult('error');
      setSaveError(t('balance', 'debtPaymentRateUnavailable'));
      return;
    }
    try {
      await recordDebtMovement(linkedDebt.key, {
        kind: 'repayment',
        ...amounts,
        paymentAccountKey: accountKey,
        // Сьогодні — без дати: сервер поставить точний час запису.
        ...(date !== localIsoDate() ? { date } : {}),
        ...(cleanNote ? { note: cleanNote.slice(0, 80) } : {}),
      });
    } catch (e) {
      hapticResult('error');
      const code = e instanceof DebtRequestError ? e.code : '';
      if (code === 'DEBT_PAYMENT_EXCEEDS_BALANCE') {
        const available = e instanceof DebtRequestError && e.available !== null ? e.available : linkedDebt.balance;
        setSaveError(
          t('balance', 'debtPaymentExceedsBalance').replace(
            '{amount}',
            formatDenominationAmount(available, linkedDebt.currency, locale),
          ),
        );
      } else if (code === 'PAYMENT_RATE_UNAVAILABLE' || code === 'ACCOUNT_DENOMINATION_MISMATCH') {
        setSaveError(t('balance', 'debtPaymentRateUnavailable'));
      } else {
        setSaveError(t('addTx', 'saveFailed'));
      }
      return;
    }
    await Promise.all([refreshAccounts(), refreshTransactions()]);
    hapticResult('success');
    saveAddTransactionDefaults({ type, categoryId, paymentAccount: paymentAccount || undefined });
    navigate('/');
  };

  const handleSave = async () => {
    if (editNotFound) return;
    setSaveError('');
    const numAmount = parseFloat(amount.replace(',', '.'));
    if (!numAmount || numAmount <= 0) return;
    const transferDestinationAmount = parseFloat(transferToAmount.replace(',', '.'));
    // Рахунок їде власним полем, а примітка лишається тим, що людина написала.
    const accountKey = paymentAccount && allowedPaymentKeys.has(paymentAccount) ? paymentAccount : null;
    const cleanNote = stripAccountFromNote(note.trim()).slice(0, 120);
    // Незмінений день при правці не надсилається: сервер замінив би точний час
    // операції північчю, а так лишає його як є.
    const txDate = isEditing && date === localDayOf(editingTransaction?.date) ? undefined : date;
    if (linkedDebt) {
      await saveDebtRepayment(numAmount, accountKey, cleanNote);
      return;
    }
    const payload = type === 'transfer'
      ? {
          amount: numAmount,
          // Both sides are dictated by the accounts, never by a free-standing
          // currency picker that the server would only reject.
          currency: transferFromDenomination,
          type,
          categoryId: 'transfer',
          date: txDate,
          note: note.trim() || undefined,
          fromAccountKey: transferFromAccountKey || undefined,
          toAccountKey: transferToAccountKey || undefined,
          transferToAmount:
            Number.isFinite(transferDestinationAmount) && transferDestinationAmount > 0
              ? transferDestinationAmount
              : numAmount,
          transferToCurrency: transferToDenomination,
        }
      : {
          amount: numAmount,
          currency,
          type,
          categoryId,
          date: txDate,
          note: cleanNote || undefined,
          accountKey,
        };
    const ok = isEditing && editId ? await updateTransaction(editId, payload) : await addTransaction(payload);
    if (!ok) {
      hapticResult('error');
      setSaveError(t('addTx', 'saveFailed'));
      return;
    }
    hapticResult('success');
    if (type !== 'transfer') {
      saveAddTransactionDefaults({
        type,
        categoryId,
        paymentAccount: paymentAccount || undefined,
      });
    }
    // Редагування повертає на екран, з якого його відкрили (частіше за все —
    // історія). Створення нової операції веде на головну, бо звідти її
    // зазвичай і починають.
    if (isEditing) goBack();
    else navigate('/');
  };

  const handleApplyTemplate = useCallback((tpl: ExpenseTemplate) => {
    if (tpl.amount != null && tpl.amount > 0) setAmount(String(tpl.amount));
    setCurrency(tpl.currency);
    setCategoryId(tpl.categoryId);
    if (tpl.note !== undefined) setNote(tpl.note);
    if (tpl.account !== undefined) setPaymentAccount(tpl.account);
    // The template carries an account, and the account carries the unit — so a
    // template saved before this rule cannot resurrect a mismatched currency.
    setCurrencyFollowsAccount(true);
  }, []);

  const handleSaveTemplate = useCallback((name: string) => {
    // The bar is only rendered outside the transfer branch, so this is a
    // belt-and-braces guard that also narrows the type for the payload.
    if (type === 'transfer') return;
    const numAmount = parseFloat(amount.replace(',', '.'));
    void saveTemplate({
      name,
      type,
      amount: Number.isFinite(numAmount) && numAmount > 0 ? numAmount : undefined,
      currency,
      categoryId,
      note: note.trim() || undefined,
      account: paymentAccount || undefined,
    });
  }, [amount, type, currency, categoryId, note, paymentAccount, saveTemplate]);

  const handleDeleteTemplate = useCallback((id: string) => {
    void deleteTemplate(id);
  }, [deleteTemplate]);

  const templateErrorText = useMemo(() => {
    if (templateError === 'limit') return t('addTx', 'templateLimitReached');
    if (templateError === 'save' || templateError === 'delete') return t('addTx', 'templateSyncFailed');
    return '';
  }, [templateError, t]);

  const isValid = useMemo(() => {
    if (editNotFound || managedByDebt) return false;
    const parsedAmount = parseFloat(amount.replace(',', '.'));
    if (!(parsedAmount > 0)) return false;
    if (type !== 'transfer') return true;
    if (!transferFromAccountKey || !transferToAccountKey || transferFromAccountKey === transferToAccountKey) {
      return false;
    }
    const parsedDestination = parseFloat(transferToAmount.replace(',', '.'));
    return parsedDestination > 0;
  }, [amount, type, transferFromAccountKey, transferToAccountKey, transferToAmount, editNotFound, managedByDebt]);

  const validationHint = useMemo(() => {
    if (editNotFound) return t('addTx', 'editNotFound');
    if (managedByDebt) return t('balance', 'debtManagedEdit');
    const parsedAmount = parseFloat(amount.replace(',', '.'));
    if (!(parsedAmount > 0)) return '';
    if (type !== 'transfer') return '';
    if (!transferFromAccountKey || !transferToAccountKey) return t('addTx', 'hintTransferAccounts');
    if (transferFromAccountKey === transferToAccountKey) return t('addTx', 'hintTransferDifferent');
    const parsedDestination = parseFloat(transferToAmount.replace(',', '.'));
    if (!(parsedDestination > 0)) return t('addTx', 'hintTransferDestination');
    return '';
  }, [
    editNotFound,
    managedByDebt,
    amount,
    type,
    transferFromAccountKey,
    transferToAccountKey,
    transferToAmount,
    t,
  ]);

  const amountKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && isValid && !editNotFound) {
      e.preventDefault();
      void handleSave();
    }
  };

  return (
    <div className={styles.container}>
      {/* Власного хрестика тут немає навмисно: він робив рівно те саме, що
          системна кнопка «назад» Telegram, яку вмикає TelegramBackButton, і
          в повноекранному режимі налазив на плаваючі кнопки самого Telegram. */}
      <header className={styles.header}>
        <h2 className={styles.title}>{isEditing ? t('addTx', 'editTitle') : t('addTx', 'title')}</h2>
      </header>

      {editNotFound ? (
        <p className={styles.editNotFoundBanner} role="alert">
          {t('addTx', 'editNotFound')}
        </p>
      ) : null}

      {saveError ? (
        <p className={styles.saveError} role="alert">
          {saveError}
        </p>
      ) : null}

      <div className={styles.typeSelector}>
        <button
          type="button"
          className={`${styles.typeBtn} ${type === 'expense' ? styles.active : ''}`}
          onClick={() => handleTypeChange('expense')}
        >
          {t('addTx', 'expense')}
        </button>
        <button
          type="button"
          className={`${styles.typeBtn} ${type === 'income' ? styles.active : ''}`}
          onClick={() => handleTypeChange('income')}
        >
          {t('addTx', 'income')}
        </button>
        <button
          type="button"
          className={`${styles.typeBtn} ${type === 'transfer' ? styles.active : ''}`}
          onClick={() => handleTypeChange('transfer')}
        >
          {t('categories', 'transfer')}
        </button>
      </div>

      {type === 'transfer' ? (
        <>
          {/* Accounts first */}
          <div className={styles.metaList}>
            <button
              type="button"
              className={`${styles.metaRow} ${missing.account && !transferFromAccountKey ? styles.metaRowMissing : ''}`}
              onClick={() => setTransferAccountSheet('from')}
            >
              <span className={styles.metaLabel}>{t('addTx', 'transferFrom')}</span>
              <span className={styles.metaValue}>
                {transferFromAccount
                  ? `${transferFromAccount.name} (${transferFromAccount.currency})`
                  : t('addTx', 'paymentAccountNone')}
                <ChevronRight size={18} strokeWidth={2} className={styles.metaChevron} />
              </span>
            </button>
            <button
              type="button"
              className={`${styles.metaRow} ${missing.account && !transferToAccountKey ? styles.metaRowMissing : ''}`}
              onClick={() => setTransferAccountSheet('to')}
            >
              <span className={styles.metaLabel}>{t('addTx', 'transferTo')}</span>
              <span className={styles.metaValue}>
                {transferToAccount
                  ? `${transferToAccount.name} (${transferToAccount.currency})`
                  : t('addTx', 'paymentAccountNone')}
                <ChevronRight size={18} strokeWidth={2} className={styles.metaChevron} />
              </span>
            </button>
          </div>

          {/* Amounts after accounts */}
          <div className={styles.transferAmounts}>
            <div className={styles.transferAmountBlock}>
              <span className={styles.transferAmountLabel}>{t('addTx', 'transferFrom')}</span>
              <div className={styles.amountRow}>
                <input
                  type="text"
                  inputMode="decimal"
                  pattern="[0-9]*[.,]?[0-9]*"
                  placeholder={t('addTx', 'amountPlaceholder')}
                  value={amount}
                  onChange={(e) => setAmount(e.target.value.replace(/[^0-9.,]/g, ''))}
                  className={styles.amountInput}
                  onKeyDown={amountKeyDown}
                />
                <span className={styles.currencyBadge}>{transferFromDenomination}</span>
              </div>
            </div>
            <div className={styles.transferArrow} aria-hidden="true">↓</div>
            <div className={styles.transferAmountBlock}>
              <span className={styles.transferAmountLabel}>{t('addTx', 'transferTo')}</span>
              <div className={styles.amountRow}>
                <input
                  type="text"
                  inputMode="decimal"
                  pattern="[0-9]*[.,]?[0-9]*"
                  placeholder={t('addTx', 'amountPlaceholder')}
                  value={transferToAmount}
                  onChange={(e) => {
                    setTransferToAmountTouched(true);
                    setTransferToAmount(e.target.value.replace(/[^0-9.,]/g, ''));
                  }}
                  className={styles.amountInput}
                  onKeyDown={amountKeyDown}
                  // Same unit on both sides: what leaves is what arrives, so
                  // there is nothing to type here.
                  readOnly={!transferUsesExchange}
                  aria-readonly={!transferUsesExchange}
                />
                <span className={styles.currencyBadge}>{transferToDenomination}</span>
              </div>
            </div>
          </div>

          {transferUsesExchange ? (
            <p className={styles.transferRateHint}>
              {transferSuggestedRate === null
                ? t('addTx', 'transferRateUnavailable')
                : `1 ${transferFromDenomination} ≈ ${transferSuggestedRate.toLocaleString(undefined, {
                    maximumFractionDigits: denominationPrecision(transferToDenomination),
                  })} ${transferToDenomination} · ${t('addTx', 'transferRateEditable')}`}
            </p>
          ) : null}

          <div className={styles.dateInline}>
            <input
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className={styles.dateInlineInput}
              aria-label={t('addTx', 'date')}
            />
          </div>
        </>
      ) : (
        <>
          <div className={styles.amountRow}>
            <input
              type="text"
              inputMode="decimal"
              pattern="[0-9]*[.,]?[0-9]*"
              placeholder={t('addTx', 'amountPlaceholder')}
              value={amount}
              onChange={(e) => {
                const v = e.target.value.replace(/[^0-9.,]/g, '');
                setAmount(v);
              }}
              className={styles.amountInput}
              autoFocus
              onKeyDown={amountKeyDown}
            />
            {currencyEditable ? (
              <select
                className={styles.currencySelect}
                value={currency}
                onChange={(e) => setCurrency(normalizeDenomination(e.target.value))}
                aria-label={t('addTx', 'amountCurrency')}
              >
                {SUPPORTED_CURRENCIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            ) : (
              // A record already written in a token unit. It is shown, not
              // offered: the picker deals in money, and re-denominating a saved
              // position would restate how much of the asset moved.
              <span className={styles.currencyBadge}>{currency}</span>
            )}
          </div>

          {accountConversionHint ? (
            <p className={styles.conversionHint}>{accountConversionHint}</p>
          ) : null}

          <div className={styles.dateInline}>
            <input
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className={styles.dateInlineInput}
              aria-label={t('addTx', 'date')}
            />
          </div>

          <ExpenseTemplateBar
            templates={templates}
            currentType={type}
            canSave={isValid && !isEditing}
            onApply={handleApplyTemplate}
            onDelete={handleDeleteTemplate}
            onSave={handleSaveTemplate}
            errorText={templateErrorText}
            labels={{
              title: t('addTx', 'templates'),
              saveAsTemplate: t('addTx', 'saveAsTemplate'),
              namePlaceholder: t('addTx', 'templateNamePlaceholder'),
              editTemplates: t('addTx', 'editTemplates'),
              cancelTemplate: t('addTx', 'cancelTemplate'),
              saveTemplate: t('addTx', 'saveTemplate'),
              deleteTemplate: (name) => t('addTx', 'deleteTemplate').replace('{name}', name),
            }}
          />

          <section className={styles.categorySection}>
            <h3 className={styles.sectionTitle}>{t('addTx', 'category')}</h3>
            {frequentCategories.length > 0 ? (
              <CategoryChips
                categories={frequentCategories}
                selectedId={categoryId}
                onSelect={setCategoryId}
                onShowAll={() => setCategorySheetOpen(true)}
                showAllLabel={t('addTx', 'allCategories')}
                missing={missing.category}
              />
            ) : (
              <button
                type="button"
                className={`${styles.metaRow} ${missing.category ? styles.metaRowMissing : ''}`}
                onClick={() => setCategorySheetOpen(true)}
              >
                <span className={styles.metaValue}>
                  {getCategoryDisplayName(categoryId)}
                  <ChevronRight size={18} strokeWidth={2} className={styles.metaChevron} />
                </span>
              </button>
            )}
          </section>

          <div className={styles.metaList}>
            <button
              type="button"
              className={`${styles.metaRow} ${missing.account ? styles.metaRowMissing : ''}`}
              onClick={() => setAccountSheetOpen(true)}
            >
              <span className={styles.metaLabel}>{t('addTx', 'paymentAccount')}</span>
              <span className={styles.metaValue}>
                {accountDisplayLabel}
                <ChevronRight size={18} strokeWidth={2} className={styles.metaChevron} />
              </span>
            </button>
            {offersDebtLink ? (
              <button type="button" className={styles.metaRow} onClick={() => setDebtSheetOpen(true)}>
                <span className={styles.metaLabel}>{t('balance', 'debtPickerLabel')}</span>
                <span className={styles.metaValue}>
                  {linkedDebt ? linkedDebt.name : t('balance', 'debtPickerNone')}
                  <ChevronRight size={18} strokeWidth={2} className={styles.metaChevron} />
                </span>
              </button>
            ) : null}
          </div>
          {missing.account || missing.category || linkedDebt || debtEffectHint ? (
            <div className={styles.metaHints}>
              {missing.account || missing.category ? (
                <p className={styles.missingHint}>
                  {missing.account && missing.category
                    ? t('addTx', 'missingBothHint')
                    : missing.account
                      ? t('addTx', 'missingAccountHint')
                      : t('addTx', 'missingCategoryHint')}
                </p>
              ) : null}
              {linkedDebt ? <p className={styles.debtHint}>{t('balance', 'debtPickerHint')}</p> : null}
              {debtEffectHint ? <p className={styles.debtHint}>{debtEffectHint}</p> : null}
            </div>
          ) : null}
        </>
      )}

      <section className={styles.noteSection}>
        <h3 className={styles.sectionTitle}>{t('addTx', 'note')}</h3>
        <input
          type="text"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder={t('addTx', 'notePlaceholder')}
          className={styles.noteInput}
          maxLength={120}
        />
      </section>

      <div className={styles.saveBarSpacer} aria-hidden="true" />

      <div className={styles.saveBar}>
        {!isValid && validationHint ? (
          <p className={styles.validationHint} role="status">
            {validationHint}
          </p>
        ) : null}
        <button
          type="button"
          onClick={() => void handleSave()}
          className={styles.saveBtn}
          disabled={!isValid}
        >
          {isEditing ? t('addTx', 'saveChanges') : t('addTx', 'save')}
        </button>
      </div>

      <OptionPickerSheet
        open={accountSheetOpen}
        title={t('addTx', 'paymentAccount')}
        onClose={() => setAccountSheetOpen(false)}
        closeLabel={t('addTx', 'cancel')}
        selectedId={paymentAccount}
        options={[
          { id: '', label: t('addTx', 'paymentAccountNone') },
          ...paymentAccountPickerItems.map(({ key, label, section }) => {
            const acc = portfolioAccounts.find((a) => a.key === key);
            return {
              id: key,
              label,
              leading: renderAccountAvatar(key),
              hint: acc?.currency,
              group: accountGroupLabels[getAccountPickerGroup(section)],
            };
          }),
        ]}
        onSelect={(id) => {
          setPaymentAccount(id);
          // Picking the account is how the unit gets picked now.
          setCurrencyFollowsAccount(true);
          setAccountSheetOpen(false);
        }}
      />

      <OptionPickerSheet
        open={transferAccountSheet !== null}
        title={transferAccountSheet === 'to' ? t('addTx', 'transferTo') : t('addTx', 'transferFrom')}
        onClose={() => setTransferAccountSheet(null)}
        closeLabel={t('addTx', 'cancel')}
        selectedId={transferAccountSheet === 'to' ? transferToAccountKey : transferFromAccountKey}
        options={[
          { id: '', label: t('addTx', 'paymentAccountNone') },
          ...transferAccountPickerItems.map((account) => ({
            id: account.key,
            label: account.name,
            hint: account.currency,
            leading: renderAccountAvatar(account.key),
            group: accountGroupLabels[getAccountPickerGroup(account.section)],
          })),
        ]}
        onSelect={(id) => {
          if (transferAccountSheet === 'to') setTransferToAccountKey(id);
          else setTransferFromAccountKey(id);
          // Picking a different account changes what the destination figure
          // means, so hand control back to the suggested rate.
          setTransferToAmountTouched(false);
          setTransferAccountSheet(null);
        }}
      />

      <OptionPickerSheet
        open={debtSheetOpen}
        title={t('balance', 'debtPickerLabel')}
        onClose={() => setDebtSheetOpen(false)}
        closeLabel={t('addTx', 'cancel')}
        selectedId={linkedDebt?.key ?? ''}
        options={[
          { id: '', label: t('balance', 'debtPickerNone') },
          ...repayableDebts.map((debt) => ({
            id: debt.key,
            label: debt.name,
            hint: formatCurrency(debt.balance, locale, debt.currency),
            leading: renderAccountAvatar(debt.key),
          })),
        ]}
        onSelect={(id) => {
          setDebtChoice(id);
          setDebtSheetOpen(false);
        }}
      />

      <CategoryPickerSheet
        open={categorySheetOpen}
        title={t('addTx', 'category')}
        categories={categoryOptions}
        selectedId={categoryId}
        onSelect={(id) => {
          setCategoryId(id);
          setCategorySheetOpen(false);
        }}
        onClose={() => setCategorySheetOpen(false)}
        closeLabel={t('addTx', 'cancel')}
        searchPlaceholder={t('addTx', 'searchCategory')}
        emptyText={t('addTx', 'noCategoryFound')}
      />
    </div>
  );
};

export default AddTransaction;
