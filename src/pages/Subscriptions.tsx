import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, Pencil, Plus, Repeat } from 'lucide-react';
import { formatCurrency, type PlannerCurrency } from '../utils/formatters';
import { formatAmountForInput } from '../utils/denomination';
import { isAccountClosed } from '../utils/accountClosing';
import { localIsoDate } from '../utils/dateRanges';
import { useTranslation } from '../i18n/LanguageContext';
import { useCategoryCatalog } from '../hooks/useCategoryCatalog';
import { hapticLight, showAppConfirm } from '../utils/notify';
import { apiFetch, guessCategory } from '../api/client';
import { usePortfolio } from '../context/PortfolioContext';
import { usePersistedState } from '../hooks/usePersistedState';
import {
  CATEGORIES,
  CUSTOM_CATEGORY_COLORS,
  CUSTOM_CATEGORY_ICONS,
  findCategory,
  getCustomCategoryData,
  inferCustomCategoryIcon,
} from '../constants/categories';
import { getCategoryIcon } from '../constants/categoryIcons';
import type { CategoryKey } from '../i18n/translations';
import Switch from '../components/ui/Switch';
import SubscriptionIcon from '../components/ui/SubscriptionIcon';
import CategoryGrid from '../components/ui/CategoryGrid';
import { findCatalogService, searchCatalog, type CatalogService } from '../constants/subscriptionCatalog';
import styles from './Subscriptions.module.css';

const getCategoryVisual = (categoryId: string) => {
  const customCategory = getCustomCategoryData(categoryId);
  const category = customCategory ? null : findCategory(categoryId);
  const iconName = customCategory
    ? inferCustomCategoryIcon(customCategory.name, customCategory.icon)
    : category?.icon ?? 'Receipt';
  const color = customCategory?.color ?? category?.color ?? '#8E8E93';
  const IconComponent = getCategoryIcon(iconName, 'Receipt');
  return { IconComponent, color };
};

const formatShortDate = (iso: string, locale: string): string =>
  new Date(iso).toLocaleDateString(locale, { day: 'numeric', month: 'short' });

const computeRenewalLabel = (iso: string, cycle: BillingCycle, locale: string): string => {
  if (!iso) return '';
  const d = new Date(iso);
  if (cycle === 'monthly') d.setMonth(d.getMonth() + 1);
  else d.setFullYear(d.getFullYear() + 1);
  return formatShortDate(d.toISOString().slice(0, 10), locale);
};

const SUBSCRIPTIONS_STORAGE_KEY = 'denga_subscriptions_v1';

type BillingCycle = 'monthly' | 'yearly';
type SubscriptionCurrency = PlannerCurrency;

const BUILTIN_EXPENSE_CATEGORIES = CATEGORIES.filter((c) => c.type === 'expense');
const DEFAULT_CATEGORY_ID = 'other_expense';

interface Subscription {
  id: string;
  name: string;
  amount: number;
  currency: SubscriptionCurrency;
  categoryId: string;
  cycle: BillingCycle;
  nextChargeDate: string;
  note?: string;
  active: boolean;
  /** Значок, вибраний вручну — якщо є, має пріоритет над каталогом сервісів і категорією. */
  icon?: string | null;
  color?: string | null;
  /** Рахунок, з якого списується підписка. Без нього списання лише записується. */
  accountKey?: string | null;
}

const normalizeSubCurrency = (raw: unknown): SubscriptionCurrency =>
  raw === 'PLN' ? 'PLN' : 'UAH';

/** Підписка списується з грошей, а не з боргу чи цілі — як і перевіряє сервер. */
const SUBSCRIPTION_ACCOUNT_SECTIONS = new Set(['bank', 'cash']);

const normalizeCategoryId = (raw: unknown): string =>
  typeof raw === 'string' && raw.trim() ? raw : DEFAULT_CATEGORY_ID;

const isSubscriptionArray = (v: unknown): v is Subscription[] =>
  Array.isArray(v) &&
  v.every(
    (item) =>
      item &&
      typeof item === 'object' &&
      typeof (item as Subscription).id === 'string' &&
      typeof (item as Subscription).amount === 'number',
  );

const Subscriptions: React.FC = () => {
  const { t, locale } = useTranslation();
  const [items, setItems] = usePersistedState<Subscription[]>(
    SUBSCRIPTIONS_STORAGE_KEY,
    [],
    { validate: isSubscriptionArray },
  );
  const [loading, setLoading] = useState(items.length === 0);
  const [name, setName] = useState('');
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState<SubscriptionCurrency>('UAH');
  const [categoryId, setCategoryId] = useState<string>(DEFAULT_CATEGORY_ID);
  const [cycle, setCycle] = useState<BillingCycle>('monthly');
  // Сьогодні за годинником людини: `toISOString()` до 03:00 за Києвом дає вчора.
  const [nextChargeDate, setNextChargeDate] = useState(() => localIsoDate());
  const [active, setActive] = useState(true);
  const [note, setNote] = useState('');
  const [accountKey, setAccountKey] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [listError, setListError] = useState('');
  const [actionError, setActionError] = useState('');
  // Names, icons and order of categories are managed in Settings → Categories.
  const { categories: categoryOptions } = useCategoryCatalog('expense');
  const [categorySheetOpen, setCategorySheetOpen] = useState(false);
  const [customIcon, setCustomIcon] = useState<string | null>(null);
  const [customColor, setCustomColor] = useState<string | null>(null);
  const [iconSheetOpen, setIconSheetOpen] = useState(false);
  const { accounts } = usePortfolio();

  const accountOptions = useMemo(() => {
    const list: Array<{ key: string; name: string }> = [];
    for (const row of accounts) {
      const key = String(row.accountKey ?? '').trim().toLowerCase();
      const section = String(row.section ?? '').trim();
      if (!key || !SUBSCRIPTION_ACCOUNT_SECTIONS.has(section)) continue;
      // З закритого рахунку нічого більше не списується: закриття його відвʼязало.
      if (isAccountClosed(row)) continue;
      list.push({ key, name: String(row.name ?? '').trim() || key });
    }
    return list;
  }, [accounts]);

  const load = useCallback(async () => {
    setListError('');
    try {
      const response = await apiFetch('/api/subscriptions');
      if (!response.ok) {
        setListError(t('subscriptions', 'loadError'));
        return;
      }
      const data = await response.json();
      if (Array.isArray(data)) {
        setItems(
          data.map((sub: Subscription) => ({
            ...sub,
            currency: normalizeSubCurrency(sub.currency),
            categoryId: normalizeCategoryId(sub.categoryId),
          }))
        );
      }
    } catch (error) {
      console.error('Error fetching subscriptions:', error);
      setListError(t('subscriptions', 'loadError'));
    } finally {
      setLoading(false);
    }
  }, [t, setItems]);

  useEffect(() => {
    void load();
  }, [load]);

  const activeItems = useMemo(() => items.filter((s) => s.active), [items]);
  const disabledItems = useMemo(() => items.filter((s) => !s.active), [items]);

  const monthlyTotals = useMemo(() => {
    const acc: Record<SubscriptionCurrency, number> = { UAH: 0, PLN: 0 };
    for (const s of activeItems) {
      const cur = normalizeSubCurrency(s.currency);
      acc[cur] += s.cycle === 'monthly' ? s.amount : s.amount / 12;
    }
    return acc;
  }, [activeItems]);

  const yearlyTotals = useMemo(() => {
    const acc: Record<SubscriptionCurrency, number> = { UAH: 0, PLN: 0 };
    for (const s of activeItems) {
      const cur = normalizeSubCurrency(s.currency);
      acc[cur] += s.cycle === 'yearly' ? s.amount : s.amount * 12;
    }
    return acc;
  }, [activeItems]);

  const resetForm = useCallback(() => {
    setName('');
    setAmount('');
    setCurrency('UAH');
    setCategoryId(DEFAULT_CATEGORY_ID);
    setCycle('monthly');
    setNextChargeDate(localIsoDate());
    setActive(true);
    setNote('');
    setAccountKey('');
    setCustomIcon(null);
    setCustomColor(null);
    setEditingId(null);
    setIsFormOpen(false);
  }, []);

  useEffect(() => {
    if (!isFormOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') resetForm();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isFormOpen, resetForm]);

  /* Сторінка під шитом не має прокручуватись разом із ним. */
  useEffect(() => {
    if (!isFormOpen) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [isFormOpen]);

  /**
   * Telegram сам зменшує вікно під клавіатуру — шит уже стає рівно над нею.
   * Рахувати висоту клавіатури вручну не можна: компенсація накладалася на
   * системну і піднімала шит удвічі вище, аж поки від нього лишалася шапка.
   * Лишається тільки дотягнути поле, на яке щойно натиснули, у видиму частину.
   */
  const scrollFieldIntoView = useCallback((e: React.FocusEvent) => {
    const field = e.target;
    if (!(field instanceof HTMLElement)) return;
    // Із затримкою: до кінця анімації клавіатури висота ще змінюється.
    window.setTimeout(() => field.scrollIntoView({ block: 'nearest' }), 300);
  }, []);

  /** Сервіс, який відповідає введеній назві: з нього беремо логотип і колір. */
  const pickedService = useMemo(() => findCatalogService(name), [name]);

  /** Поки назва порожня — показуємо весь каталог, далі звужуємо під набране. */
  const serviceMatches = useMemo(() => searchCatalog(name, 8), [name]);

  /** Номер останнього вибору з довідника — щоб пізня відповідь не перебила новіший. */
  const serviceGuessRef = useRef(0);

  const applyService = useCallback((service: CatalogService) => {
    setName(service.name);
    setCategoryId(service.categoryId);
    hapticLight();
    // Довідник знає лише вбудовані категорії. Сервер класифікує так само, як
    // банківське списання цього сервісу, — з власними «Підписками» людини й
    // правилами, яких вона навчила. Поки відповіді немає або сервер нічого не
    // знає, лишається категорія з довідника.
    const request = ++serviceGuessRef.current;
    void guessCategory(service.name)
      .then((guess) => {
        if (request !== serviceGuessRef.current || guess.source === 'fallback') return;
        setCategoryId((current) => (current === service.categoryId ? guess.categoryId : current));
      })
      .catch(() => {});
  }, []);

  const categoryDisplayName = useCallback(
    (id: string): string => {
      const fromCatalog = categoryOptions.find((c) => c.id === id);
      if (fromCatalog) return fromCatalog.name;
      const fromLegacy = getCustomCategoryData(id)?.name;
      if (fromLegacy) return fromLegacy;
      if (BUILTIN_EXPENSE_CATEGORIES.some((c) => c.id === id)) {
        return t('categories', id as CategoryKey);
      }
      return t('categories', DEFAULT_CATEGORY_ID);
    },
    [t, categoryOptions],
  );

  const canSave = useMemo(() => {
    const numericAmount = Number(amount.replace(',', '.'));
    return Boolean(name.trim()) && numericAmount > 0 && Boolean(nextChargeDate);
  }, [amount, name, nextChargeDate]);

  const onSave = async () => {
    setActionError('');
    const numericAmount = Number(amount.replace(',', '.'));
    if (!name.trim() || !numericAmount || numericAmount <= 0 || !nextChargeDate) return;
    try {
      const response = await apiFetch(
        editingId ? `/api/subscriptions/${editingId}` : '/api/subscriptions',
        {
          method: editingId ? 'PATCH' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: name.trim(),
            amount: numericAmount,
            currency,
            categoryId,
            cycle,
            nextChargeDate,
            active,
            icon: customIcon,
            color: customColor,
            note: note.trim(),
            accountKey: accountKey || null,
          }),
        }
      );
      if (!response.ok) {
        setActionError(t('subscriptions', 'saveError'));
        return;
      }
      const saved = (await response.json()) as Subscription;
      const normalizedSaved: Subscription = {
        ...saved,
        currency: normalizeSubCurrency(saved.currency),
        categoryId: normalizeCategoryId(saved.categoryId),
      };
      if (editingId) {
        setItems((prev) => prev.map((s) => (s.id === editingId ? { ...s, ...normalizedSaved } : s)));
      } else {
        setItems((prev) => [normalizedSaved, ...prev]);
      }
      resetForm();
    } catch (error) {
      console.error('Error saving subscription:', error);
      setActionError(t('subscriptions', 'saveError'));
    }
  };

  const onDelete = async (id: string) => {
    setActionError('');
    if (!(await showAppConfirm(t('subscriptions', 'deleteConfirm')))) {
      return;
    }
    try {
      const response = await apiFetch(`/api/subscriptions/${id}`, { method: 'DELETE' });
      if (!response.ok) {
        setActionError(t('subscriptions', 'saveError'));
        return;
      }
      setItems((prev) => prev.filter((s) => s.id !== id));
      if (editingId === id) resetForm();
    } catch (error) {
      console.error('Error deleting subscription:', error);
      setActionError(t('subscriptions', 'saveError'));
    }
  };

  const onEdit = (sub: Subscription) => {
    setActionError('');
    setEditingId(sub.id);
    setIsFormOpen(true);
    setName(sub.name);
    setAmount(formatAmountForInput(sub.amount, normalizeSubCurrency(sub.currency)));
    setCurrency(normalizeSubCurrency(sub.currency));
    setCategoryId(normalizeCategoryId(sub.categoryId));
    setCycle(sub.cycle);
    setNextChargeDate(sub.nextChargeDate);
    setActive(sub.active);
    setCustomIcon(sub.icon ?? null);
    setCustomColor(sub.color ?? null);
    setNote(sub.note ?? '');
    setAccountKey(sub.accountKey ?? '');
  };

  const renderTotals = (totals: Record<SubscriptionCurrency, number>) => {
    const withValue = (['UAH', 'PLN'] as SubscriptionCurrency[]).filter((cur) => totals[cur] > 0);
    const shown = withValue.length > 0 ? withValue : (['UAH'] as SubscriptionCurrency[]);
    return (
      <div className={styles.summaryStack}>
        {shown.map((cur) => (
          <span key={cur} className={styles.summaryValue}>
            {formatCurrency(totals[cur], locale, cur)}
          </span>
        ))}
      </div>
    );
  };

  const renderCard = (sub: Subscription, opts: { muted?: boolean }) => {
    const subCurrency = normalizeSubCurrency(sub.currency);
    // Це дата наступного списання, а не день, коли підписку завели.
    const chargeDate = formatShortDate(sub.nextChargeDate, locale);

    return (
      <button
        key={sub.id}
        type="button"
        className={`${styles.item} ${opts.muted ? styles.itemDisabled : ''}`}
        onClick={() => onEdit(sub)}
      >
        <SubscriptionIcon
          name={sub.name}
          categoryId={sub.categoryId}
          icon={sub.icon}
          color={sub.color}
          size={46}
        />
        <div className={styles.itemInfo}>
          <span className={styles.itemName}>{sub.name}</span>
          <span className={styles.itemDate}>
            {t('subscriptions', 'chargePrefix')} {chargeDate}
          </span>
        </div>
        <div className={styles.itemRight}>
          <span className={styles.itemAmount}>{formatCurrency(sub.amount, locale, subCurrency)}</span>
          <span className={styles.itemCycle}>
            {sub.cycle === 'monthly' ? t('subscriptions', 'monthly') : t('subscriptions', 'yearly')}
            <Repeat size={12} strokeWidth={2.2} />
          </span>
        </div>
      </button>
    );
  };

  return (
    <div className={styles.container}>
      <header className={styles.header}>
        <h1 className={styles.title}>{t('subscriptions', 'title')}</h1>
        <span className={styles.subtitle}>{t('subscriptions', 'subtitle')}</span>
      </header>

      {listError ? (
        <p className={styles.bannerError} role="alert">
          {listError}
        </p>
      ) : null}
      {actionError ? (
        <p className={styles.bannerError} role="alert">
          {actionError}
        </p>
      ) : null}

      <div className={styles.summaryGrid}>
        <div className={styles.summaryCard}>
          <span className={styles.summaryLabel}>{t('subscriptions', 'monthlyTotal')}</span>
          {renderTotals(monthlyTotals)}
        </div>
        <div className={styles.summaryCard}>
          <span className={styles.summaryLabel}>{t('subscriptions', 'yearlyTotal')}</span>
          {renderTotals(yearlyTotals)}
        </div>
      </div>

      <div className={styles.countRow}>
        {t('subscriptions', 'activeCount')}: <strong>{activeItems.length}</strong>
      </div>

      <section className={styles.listSection}>
        {loading ? (
          <p className={styles.emptyText}>{t('common', 'loading')}</p>
        ) : activeItems.length === 0 && disabledItems.length === 0 ? (
          <p className={styles.emptyText}>{t('subscriptions', 'empty')}</p>
        ) : null}

        {!loading && activeItems.length > 0 ? <div className={styles.list}>{activeItems.map((sub) => renderCard(sub, {}))}</div> : null}
      </section>

      {!loading && disabledItems.length > 0 ? (
        <section className={styles.listSection}>
          <h2 className={styles.subsectionTitle}>{t('subscriptions', 'disabledSection')}</h2>
          <div className={styles.list}>{disabledItems.map((sub) => renderCard(sub, { muted: true }))}</div>
        </section>
      ) : null}

      {isFormOpen ? (
        <div className={styles.sheetOverlay} role="presentation" onClick={resetForm}>
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="subscriptions-form-title"
            className={styles.sheet}
            onClick={(e) => e.stopPropagation()}
          >
            <div className={styles.sheetGrabber} aria-hidden="true" />
            <header className={styles.sheetHeader}>
              <button
                type="button"
                className={`${styles.headerPill} ${styles.headerPillGhost}`}
                onClick={resetForm}
              >
                {t('addTx', 'cancel')}
              </button>
              <h2 id="subscriptions-form-title" className={styles.sheetTitle}>
                {editingId ? t('subscriptions', 'edit') : t('subscriptions', 'addTitle')}
              </h2>
              <button
                type="button"
                className={`${styles.headerPill} ${styles.headerPillPrimary}`}
                disabled={!canSave}
                onClick={() => void onSave()}
              >
                {/* Коротко, як в iOS: що саме зберігаємо — написано в заголовку. */}
                {t('addTx', 'save')}
              </button>
            </header>

            <div className={styles.sheetBody} onFocus={scrollFieldIntoView}>
              {actionError ? (
                <p className={styles.formError} role="alert">
                  {actionError}
                </p>
              ) : null}

              <div
                className={styles.heroCard}
                style={{ background: customColor ?? pickedService?.color ?? getCategoryVisual(categoryId).color }}
              >
                <button
                  type="button"
                  className={styles.heroIconBtn}
                  onClick={() => setIconSheetOpen(true)}
                  aria-label={t('addTx', 'chooseIcon')}
                >
                  <SubscriptionIcon
                    name={name}
                    categoryId={categoryId}
                    service={pickedService}
                    icon={customIcon}
                    color={customColor}
                    size={46}
                  />
                  <span className={styles.heroIconEditBadge} aria-hidden="true">
                    <Pencil size={11} strokeWidth={2.4} />
                  </span>
                </button>
                <div className={styles.heroInfo}>
                  <span className={styles.heroName}>{name.trim() || t('subscriptions', 'addTitle')}</span>
                  <span className={styles.heroDate}>
                    {t('subscriptions', 'chargePrefix')} {nextChargeDate ? formatShortDate(nextChargeDate, locale) : ''}
                  </span>
                </div>
              </div>

              {serviceMatches.length > 0 ? (
                <div className={styles.serviceRow} role="list">
                  {serviceMatches.map((service) => (
                    <button
                      key={service.id}
                      type="button"
                      role="listitem"
                      className={`${styles.serviceChip} ${
                        pickedService?.id === service.id ? styles.serviceChipActive : ''
                      }`}
                      onClick={() => applyService(service)}
                    >
                      <SubscriptionIcon
                        name={service.name}
                        categoryId={service.categoryId}
                        service={service}
                        size={44}
                      />
                      <span className={styles.serviceChipName}>{service.name}</span>
                    </button>
                  ))}
                </div>
              ) : null}

              <div className={styles.group}>
                <label className={styles.row}>
                  <span className={styles.rowLabel}>{t('subscriptions', 'name')}</span>
                  <input
                    type="text"
                    className={styles.rowField}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Netflix"
                  />
                </label>

                <label className={styles.row}>
                  <span className={styles.rowLabel}>{t('subscriptions', 'amount')}</span>
                  <div className={styles.amountFieldGroup}>
                    <input
                      type="text"
                      inputMode="decimal"
                      className={styles.amountFieldInput}
                      value={amount}
                      onChange={(e) => setAmount(e.target.value.replace(/[^0-9.,]/g, ''))}
                      placeholder="0"
                      aria-label={t('subscriptions', 'amount')}
                    />
                    <span className={styles.amountDivider} aria-hidden="true" />
                    <select
                      className={styles.amountCurrencySelect}
                      value={currency}
                      onChange={(e) => setCurrency(e.target.value as SubscriptionCurrency)}
                      aria-label="Currency"
                    >
                      <option value="UAH">₴</option>
                      <option value="PLN">zł</option>
                    </select>
                  </div>
                </label>

                <button
                  type="button"
                  className={styles.row}
                  onClick={() => setCategorySheetOpen(true)}
                >
                  <span className={styles.rowLabel}>{t('subscriptions', 'category')}</span>
                  <span className={styles.rowValue}>
                    {categoryDisplayName(categoryId)}
                    <ChevronRight size={18} strokeWidth={2} className={styles.rowChevron} />
                  </span>
                </button>

                {/* Без рахунку списання лише записується; з рахунком — ще й зменшує його баланс. */}
                <label className={styles.row}>
                  <span className={styles.rowLabel}>{t('subscriptions', 'account')}</span>
                  <select
                    className={`${styles.rowField} ${styles.rowSelect}`}
                    value={accountKey}
                    onChange={(e) => setAccountKey(e.target.value)}
                  >
                    <option value="">{t('subscriptions', 'accountNone')}</option>
                    {accountOptions.map((option) => (
                      <option key={option.key} value={option.key}>
                        {option.name}
                      </option>
                    ))}
                    {/* Рахунок, що вже стоїть на підписці, лишається у списку, навіть якщо
                        тепер він в іншому розділі, — інакше вибір зник би непомітно. */}
                    {accountKey && !accountOptions.some((option) => option.key === accountKey) ? (
                      <option value={accountKey}>
                        {String(
                          accounts.find((row) => String(row.accountKey ?? '').toLowerCase() === accountKey)?.name ??
                            accountKey,
                        )}
                      </option>
                    ) : null}
                  </select>
                </label>
              </div>

              <div className={styles.group}>
                <label className={styles.row}>
                  <span className={styles.rowLabel}>{t('subscriptions', 'nextChargeDate')}</span>
                  <input
                    type="date"
                    className={styles.rowDatePill}
                    value={nextChargeDate}
                    onChange={(e) => setNextChargeDate(e.target.value)}
                  />
                </label>

                <div className={`${styles.row} ${styles.rowSwitch}`}>
                  <span className={styles.rowLabel}>{t('subscriptions', 'active')}</span>
                  <Switch checked={active} onChange={setActive} aria-label={t('subscriptions', 'active')} />
                </div>

                <label className={styles.row}>
                  <span className={styles.rowLabel}>{t('subscriptions', 'cycle')}</span>
                  <select
                    className={`${styles.rowField} ${styles.rowSelect}`}
                    value={cycle}
                    onChange={(e) => setCycle(e.target.value as BillingCycle)}
                  >
                    <option value="monthly">{t('subscriptions', 'monthly')}</option>
                    <option value="yearly">{t('subscriptions', 'yearly')}</option>
                  </select>
                </label>
              </div>

              {nextChargeDate ? (
                <p className={styles.groupCaption}>
                  {t('subscriptions', 'renewCaption')
                    .replace('{start}', formatShortDate(nextChargeDate, locale))
                    .replace('{next}', computeRenewalLabel(nextChargeDate, cycle, locale))
                    .replace(
                      '{amount}',
                      formatCurrency(Number(amount.replace(',', '.')) || 0, locale, currency),
                    )}
                </p>
              ) : null}

              <div className={styles.group}>
                <label className={styles.row}>
                  <span className={styles.rowLabel}>{t('subscriptions', 'note')}</span>
                  <input
                    type="text"
                    className={styles.rowField}
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder="—"
                  />
                </label>
              </div>

              {editingId ? (
                <button type="button" className={styles.deleteRow} onClick={() => void onDelete(editingId)}>
                  {t('subscriptions', 'delete')}
                </button>
              ) : null}
            </div>
          </section>
        </div>
      ) : null}

      {categorySheetOpen ? (
        <div
          className={styles.categoryOverlay}
          role="presentation"
          onClick={() => setCategorySheetOpen(false)}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="subscriptions-category-title"
            className={styles.categorySheet}
            onClick={(e) => e.stopPropagation()}
          >
            <div className={styles.sheetGrabber} aria-hidden="true" />
            <header className={styles.sheetHeader}>
              {/* Невидима пілюля-дублікат праворуч — щоб заголовок лишався по центру,
                  як у формі підписки, навіть без кнопки збереження зліва. */}
              <span
                className={`${styles.headerPill} ${styles.headerPillGhost}`}
                style={{ visibility: 'hidden' }}
                aria-hidden="true"
              >
                {t('addTx', 'cancel')}
              </span>
              <h2 id="subscriptions-category-title" className={styles.sheetTitle}>
                {t('subscriptions', 'category')}
              </h2>
              <button
                type="button"
                className={`${styles.headerPill} ${styles.headerPillGhost}`}
                onClick={() => setCategorySheetOpen(false)}
              >
                {t('addTx', 'cancel')}
              </button>
            </header>
            <div className={styles.categorySheetBody}>
              <CategoryGrid
                categories={categoryOptions}
                selectedId={categoryId}
                onSelect={(id) => {
                  setCategoryId(id);
                  setCategorySheetOpen(false);
                }}
              />
            </div>
          </section>
        </div>
      ) : null}

      {iconSheetOpen ? (
        <div
          className={styles.categoryOverlay}
          role="presentation"
          onClick={() => setIconSheetOpen(false)}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="subscriptions-icon-title"
            className={styles.categorySheet}
            onClick={(e) => e.stopPropagation()}
          >
            <div className={styles.sheetGrabber} aria-hidden="true" />
            <header className={styles.sheetHeader}>
              <span
                className={`${styles.headerPill} ${styles.headerPillGhost}`}
                style={{ visibility: 'hidden' }}
                aria-hidden="true"
              >
                {t('addTx', 'cancel')}
              </span>
              <h2 id="subscriptions-icon-title" className={styles.sheetTitle}>
                {t('subscriptions', 'customIconTitle')}
              </h2>
              <button
                type="button"
                className={`${styles.headerPill} ${styles.headerPillGhost}`}
                onClick={() => setIconSheetOpen(false)}
              >
                {t('addTx', 'cancel')}
              </button>
            </header>
            <div className={styles.categorySheetBody}>
              <p className={styles.iconPickerLabel}>{t('addTx', 'chooseIcon')}</p>
              <div className={styles.iconPickerGrid}>
                {CUSTOM_CATEGORY_ICONS.map((iconName) => {
                  const IconComponent = getCategoryIcon(iconName, 'Tag');
                  const selected = customIcon === iconName;
                  return (
                    <button
                      key={iconName}
                      type="button"
                      className={`${styles.iconPickBtn} ${selected ? styles.iconPickBtnSelected : ''}`}
                      onClick={() => {
                        setCustomIcon(iconName);
                        if (!customColor) setCustomColor(CUSTOM_CATEGORY_COLORS[0]);
                      }}
                    >
                      <IconComponent size={20} strokeWidth={1.8} />
                    </button>
                  );
                })}
              </div>

              <p className={styles.iconPickerLabel}>{t('addTx', 'chooseColor')}</p>
              <div className={styles.colorPickerGrid}>
                {CUSTOM_CATEGORY_COLORS.map((color) => (
                  <button
                    key={color}
                    type="button"
                    className={`${styles.colorPickBtn} ${customColor === color ? styles.colorPickBtnSelected : ''}`}
                    style={{ backgroundColor: color }}
                    onClick={() => setCustomColor(color)}
                  />
                ))}
              </div>

              {customIcon ? (
                <div className={styles.resetIconRow}>
                  <button
                    type="button"
                    className={styles.resetIconBtn}
                    onClick={() => {
                      setCustomIcon(null);
                      setCustomColor(null);
                      setIconSheetOpen(false);
                    }}
                  >
                    {t('subscriptions', 'resetIcon')}
                  </button>
                </div>
              ) : null}
            </div>
          </section>
        </div>
      ) : null}

      <button
        type="button"
        className={styles.floatingAddBtn}
        aria-label={t('subscriptions', 'add')}
        onClick={() => {
          if (!isFormOpen) {
            setName('');
            setAmount('');
            setCurrency('UAH');
            setCategoryId(DEFAULT_CATEGORY_ID);
            setCycle('monthly');
            setNextChargeDate(localIsoDate());
            setActive(true);
            setNote('');
            setAccountKey('');
            setCustomIcon(null);
            setCustomColor(null);
            setEditingId(null);
            setActionError('');
          }
          setIsFormOpen((prev) => !prev);
        }}
      >
        <Plus size={22} strokeWidth={2.4} />
      </button>
    </div>
  );
};

export default Subscriptions;
