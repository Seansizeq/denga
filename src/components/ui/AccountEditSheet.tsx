import React, { useMemo, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { useTranslation } from '../../i18n/LanguageContext';
import { AccountIconGlyph, type AccountIconKey } from '../../utils/accountIcons';
import {
  DENOMINATIONS,
  formatAmountForInput,
  formatDenominationAmount,
  isCryptoDenomination,
  normalizeDenomination,
  roundForDenomination,
  type Denomination,
} from '../../utils/denomination';
import { AccountRowAvatar } from './AccountRowAvatar';
import { showAppConfirm } from '../../utils/notify';
import { isMoneySection, type AccountGroup } from '../../utils/accountGroups';
import FormSheet from './FormSheet';
import styles from './FormSheet.module.css';

export type EditableAccount = {
  accountKey: string;
  section: 'bank' | 'cash' | 'crypto' | 'stocks' | 'debt';
  sortIndex: number;
  name: string;
  primaryAmount: number;
  /** The unit the balance is counted in — fiat currency or crypto asset. */
  primaryCurrency: Denomination;
  subText: string;
  iconTone: 'bank' | 'cash' | 'crypto' | 'stocks' | 'debt' | 'neutral';
  badge: string;
  /** Empty string = automatic icon from section / account key. */
  iconKey: string;
  debtDirection: 'owed_to_me' | 'owed_by_me' | null;
  /** Коли рахунок закрили; `null` — він ще в гаманці. */
  closedAt?: string | null;
  /** Своя група, під якою рахунок стоїть у гаманці; лише для банку й готівки. */
  groupId?: string | null;
  /**
   * Лише для нового боргу: рахунок, з якого пішли (чи на який прийшли) гроші.
   * Тоді борг заводиться разом із переказом, і картка рухається теж.
   */
  fundingAccountKey?: string;
};

/** Рахунок, через який можуть рухатися гроші нового боргу. */
export type FundingAccount = {
  accountKey: string;
  name: string;
  primaryCurrency: Denomination;
};

/**
 * Чи міняли баланс у формі — і від якого числа.
 *
 * Форма рахунку — це ще й назва, значок, розділ. Доки вона завжди надсилала
 * баланс цілком, перейменування рахунку, на який щойно лягла операція з банку,
 * повертало старий баланс, а різницю записувало «корекцією». Тепер баланс
 * їде лише змінений і разом із числом, від якого його редагували.
 */
export interface BalanceEdit {
  changed: boolean;
  /** Баланс, який людина бачила, коли редагувала. */
  expected: number;
}

/**
 * Рахунок рухався, поки його редагували. Несе поточний баланс, щоб форма
 * показала його й дала зберегти свідомо.
 */
export class BalanceChangedError extends Error {
  readonly currentAmount: number;

  constructor(currentAmount: number) {
    super('balance changed while editing');
    this.name = 'BalanceChangedError';
    this.currentAmount = currentAmount;
  }
}

/** Сервер відмовив із кодом — форма показує причину, а не «не вдалося». */
export class AccountSaveError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code || 'save failed');
    this.name = 'AccountSaveError';
    this.code = code;
  }
}

interface AccountEditSheetProps {
  initial: EditableAccount;
  /** Свої групи: банк і готівку можна покласти в будь-яку з них. */
  groups?: readonly AccountGroup[];
  /** Банк і готівка — куди міг піти чи звідки міг прийти новий борг. */
  fundingAccounts?: readonly FundingAccount[];
  /**
   * По рахунку вже є операції. Тоді його знак «актив / зобовʼязання» не
   * перемикається: відкат кожної операції пішов би в інший бік.
   */
  hasOperations?: boolean;
  onClose: () => void;
  onSave: (next: EditableAccount, balance: BalanceEdit) => Promise<void>;
  onDelete?: (accountKey: string) => Promise<void>;
  /** Закрити рахунок або відкрити його назад. */
  onSetClosed?: (accountKey: string, closed: boolean) => Promise<void>;
}

const isLiability = (section: EditableAccount['section'], direction: EditableAccount['debtDirection']) =>
  section === 'debt' && direction === 'owed_by_me';

const SAVE_ERROR_KEYS: Record<
  string,
  | 'debtDirectionLocked'
  | 'debtAmountNegative'
  | 'debtPaymentRateUnavailable'
  | 'debtPaymentAccountRequired'
  | 'accountHasOperations'
  | 'goalAccountReadonly'
  | 'customGroupErrorGone'
  | 'customGroupErrorSection'
> = {
  DEBT_DIRECTION_LOCKED: 'debtDirectionLocked',
  DEBT_AMOUNT_NEGATIVE: 'debtAmountNegative',
  PAYMENT_RATE_UNAVAILABLE: 'debtPaymentRateUnavailable',
  ACCOUNT_DENOMINATION_MISMATCH: 'debtPaymentRateUnavailable',
  PAYMENT_ACCOUNT_REQUIRED: 'debtPaymentAccountRequired',
  // Видалити рахунок із операціями не можна — його закривають.
  ACCOUNT_HAS_OPERATIONS: 'accountHasOperations',
  GOAL_ACCOUNT_READONLY: 'goalAccountReadonly',
  // Групу видалили на іншому пристрої, поки форма була відкрита.
  ACCOUNT_GROUP_NOT_FOUND: 'customGroupErrorGone',
  ACCOUNT_GROUP_SECTION: 'customGroupErrorSection',
};

const parseMoney = (raw: string): number | null => {
  const clean = raw.replace(/\s+/g, '').replace(',', '.');
  if (!clean) return null;
  const n = Number(clean);
  return Number.isFinite(n) ? n : null;
};

const COLOR_OPTIONS: Array<{
  tone: EditableAccount['iconTone'];
  labelKey: 'colorBank' | 'colorCash' | 'colorCrypto' | 'colorStocks' | 'colorDebt' | 'colorNeutral';
  swatch: string;
}> = [
  { tone: 'bank',    labelKey: 'colorBank',    swatch: '#ffb020' },
  { tone: 'cash',    labelKey: 'colorCash',    swatch: '#8f74ff' },
  { tone: 'crypto',  labelKey: 'colorCrypto',  swatch: '#58b7ff' },
  { tone: 'stocks',  labelKey: 'colorStocks',  swatch: '#4ade80' },
  { tone: 'debt',    labelKey: 'colorDebt',    swatch: '#ff6b6b' },
  { tone: 'neutral', labelKey: 'colorNeutral', swatch: '#73737c' },
];

/** Той самий колір, що й у кружечку вибору — картка вгорі форми ним заливається. */
const COLOR_BY_TONE: Record<EditableAccount['iconTone'], string> = {
  bank: '#ffb020',
  cash: '#8f74ff',
  crypto: '#58b7ff',
  stocks: '#4ade80',
  debt: '#ff6b6b',
  neutral: '#73737c',
};

const LUCIDE_PICKS: Array<{
  key: Exclude<AccountIconKey, 'auto'>;
  labelKey:
    | 'iconCard' | 'iconBank' | 'iconWallet' | 'iconCash' | 'iconSavings'
    | 'iconCrypto' | 'iconStocks' | 'iconStable' | 'iconDebt';
}> = [
  { key: 'CreditCard',       labelKey: 'iconCard'    },
  { key: 'Landmark',         labelKey: 'iconBank'    },
  { key: 'Wallet',           labelKey: 'iconWallet'  },
  { key: 'Banknote',         labelKey: 'iconCash'    },
  { key: 'PiggyBank',        labelKey: 'iconSavings' },
  { key: 'Coins',            labelKey: 'iconCrypto'  },
  { key: 'TrendingUp',       labelKey: 'iconStocks'  },
  { key: 'CircleDollarSign', labelKey: 'iconStable'  },
  { key: 'HandCoins',        labelKey: 'iconDebt'    },
];

/** Розділи звуться так само, як у гаманці й у пікері типу рахунку. */
const SECTION_LABEL_KEYS: Record<
  EditableAccount['section'],
  'sectionBank' | 'sectionCash' | 'sectionCrypto' | 'sectionStocks' | 'sectionDebt'
> = {
  bank:   'sectionBank',
  cash:   'sectionCash',
  crypto: 'sectionCrypto',
  stocks: 'sectionStocks',
  debt:   'sectionDebt',
};

const SECTION_PLACEHOLDER_KEYS: Record<
  EditableAccount['section'],
  'placeholderBank' | 'placeholderCash' | 'placeholderCrypto' | 'placeholderStocks' | 'placeholderDebt'
> = {
  bank:   'placeholderBank',
  cash:   'placeholderCash',
  crypto: 'placeholderCrypto',
  stocks: 'placeholderStocks',
  debt:   'placeholderDebt',
};

/** Значення селекта «Розділ» для своєї групи. */
const GROUP_OPTION_PREFIX = 'group:';

const AccountEditSheet: React.FC<AccountEditSheetProps> = ({
  initial,
  groups = [],
  fundingAccounts = [],
  hasOperations = false,
  onClose,
  onSave,
  onDelete,
  onSetClosed,
}) => {
  const { t, locale } = useTranslation();
  const [name, setName] = useState(() => initial.name);
  // Поле показує залишок округленим до копійок (чи до знаків монети), а не
  // таким, як він лежить у базі: там навмисно девʼять знаків.
  const [amount, setAmount] = useState(() =>
    formatAmountForInput(initial.primaryAmount, normalizeDenomination(initial.primaryCurrency)),
  );
  // Баланс, від якого редагуємо. Після відмови «рахунок рухався» стає тим, що
  // зараз на сервері: друге збереження — уже свідоме, з новим числом перед очима.
  const [baseAmount, setBaseAmount] = useState(() => initial.primaryAmount);
  const [currency, setCurrency] = useState<Denomination>(() => normalizeDenomination(initial.primaryCurrency));
  const [section, setSection] = useState<EditableAccount['section']>(() => initial.section);
  // Група з рахунку лишається, навіть коли форма її ще не знає (кеш груп
  // старший за рахунок): інакше збереження назви тихо виймало б рахунок із групи.
  const [groupId, setGroupId] = useState<string | null>(() => initial.groupId ?? null);
  const group = groupId ? groups.find((g) => g.id === groupId) ?? null : null;
  // Свої групи — лише для «звичайних грошей»: крипта, акції й борг у них не лягають.
  const groupOptions = isMoneySection(section) ? groups : [];
  const sectionValue = group ? `${GROUP_OPTION_PREFIX}${group.id}` : section;
  const handleSectionChange = (value: string) => {
    if (value.startsWith(GROUP_OPTION_PREFIX)) {
      setGroupId(value.slice(GROUP_OPTION_PREFIX.length));
      if (!isMoneySection(section)) setSection('bank');
      return;
    }
    setGroupId(null);
    setSection(value as EditableAccount['section']);
  };
  const [iconKey, setIconKey] = useState(() => (initial.iconKey ?? '').trim());
  const [debtDirection, setDebtDirection] = useState<'owed_to_me' | 'owed_by_me'>(
    () => (initial.debtDirection === 'owed_by_me' ? 'owed_by_me' : 'owed_to_me'),
  );
  const [iconTone, setIconTone] = useState<EditableAccount['iconTone']>(() => initial.iconTone);
  const [fundingAccountKey, setFundingAccountKey] = useState('');

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const isCreateMode = useMemo(() => !initial.accountKey.trim(), [initial.accountKey]);
  // Закритий рахунок відкривають тією самою кнопкою, якою закрили.
  const isClosed = Boolean(initial.closedAt);
  // Знак рахунку зафіксовано, щойно по ньому є операції (див. сервер,
  // `DEBT_DIRECTION_LOCKED`). Перейменувати чи перефарбувати — можна.
  const signLocked = !isCreateMode && hasOperations;
  const initialLiability = isLiability(initial.section, initial.debtDirection);
  const flipsSign = (nextSection: EditableAccount['section'], nextDirection: EditableAccount['debtDirection']) =>
    signLocked && isLiability(nextSection, nextDirection) !== initialLiability;
  const fundingLabel = t('balance', debtDirection === 'owed_by_me' ? 'debtFundingLabelOwedByMe' : 'debtFundingLabelOwedToMe');

  const previewAccountKey = useMemo(() => {
    const k = initial.accountKey.trim();
    if (k) return k;
    const slug = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    return slug || 'account';
  }, [initial.accountKey, name]);

  // The denomination is the coin: no second place to state it, so the two
  // can no longer disagree.
  const previewCryptoSymbol = useMemo(
    () => (isCryptoDenomination(currency) ? currency : null),
    [currency],
  );

  /**
   * Чи баланс лишили таким, яким він стояв у полі. Поле показує залишок
   * округленим, тож і порівнювати треба з округленим: інакше збереження однієї
   * назви бачило «1233.32 замість 1233.3234234324» і писало корекцію на хвіст,
   * якого людина навіть не бачила.
   */
  const balanceUntouched = (entered: number) =>
    entered === roundForDenomination(baseAmount, normalizeDenomination(initial.primaryCurrency));

  const handleSave = async () => {
    const n = parseMoney(amount);
    if (!name.trim() || n === null) return;
    if (section === 'debt' && n < 0) {
      setError(t('balance', 'debtAmountNegative'));
      return;
    }
    if (flipsSign(section, section === 'debt' ? debtDirection : null)) {
      setError(t('balance', 'debtDirectionLocked'));
      return;
    }
    setError('');
    setSaving(true);
    try {
      // sub_text is a free-form note again; the position lives in the balance.
      const builtSubText = initial.subText;
      await onSave(
        {
          ...initial,
          section,
          groupId: isMoneySection(section) ? groupId : null,
          name: name.trim(),
          primaryAmount: n,
          primaryCurrency: currency,
          subText: builtSubText,
          badge: initial.badge,
          iconKey: iconKey.trim(),
          debtDirection: section === 'debt' ? debtDirection : null,
          iconTone,
          fundingAccountKey: isCreateMode && section === 'debt' && n > 0 ? fundingAccountKey : '',
        },
        { changed: isCreateMode || !balanceUntouched(n), expected: baseAmount },
      );
      onClose();
    } catch (e) {
      if (e instanceof BalanceChangedError) {
        setBaseAmount(e.currentAmount);
        setError(
          t('accountEditor', 'balanceChanged').replace(
            '{amount}',
            formatDenominationAmount(e.currentAmount, normalizeDenomination(initial.primaryCurrency), locale),
          ),
        );
        return;
      }
      // Мертва група не має лишатися вибраною: наступне збереження впало б знову.
      if (e instanceof AccountSaveError && e.code === 'ACCOUNT_GROUP_NOT_FOUND') setGroupId(null);
      const knownKey = e instanceof AccountSaveError ? SAVE_ERROR_KEYS[e.code] : undefined;
      setError(knownKey ? t('balance', knownKey) : t('addTx', 'saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!onDelete || isCreateMode) return;
    setError('');
    // Рахунок із операціями сервер видалити не дасть, і питати «видалити?»,
    // щоб потім показати відмову, — знущання. Такий рахунок закривають.
    if (hasOperations) {
      setError(t('balance', 'accountHasOperations'));
      return;
    }
    const confirmMessage =
      initial.section === 'debt' && initial.primaryAmount > 0
        ? t('balance', 'debtDeleteConfirmWithBalance')
        : t('addTx', 'deleteConfirm');
    const ok = await showAppConfirm(confirmMessage);
    if (!ok) return;
    setSaving(true);
    try {
      await onDelete(initial.accountKey);
      onClose();
    } catch (e) {
      const knownKey = e instanceof AccountSaveError ? SAVE_ERROR_KEYS[e.code] : undefined;
      setError(knownKey ? t('balance', knownKey) : t('addTx', 'saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  /**
   * Закриття й відкриття назад.
   *
   * Перед закриттям кажемо те, чого з форми не видно: залишок перестане
   * рахуватися в капіталі. Історія лишається — саме заради цього закриття й є.
   */
  const handleSetClosed = async (closed: boolean) => {
    if (!onSetClosed || isCreateMode) return;
    setError('');
    if (closed) {
      const balanceLine = t('balance', 'accountCloseConfirmBalance').replace(
        '{amount}',
        formatDenominationAmount(initial.primaryAmount, normalizeDenomination(initial.primaryCurrency), locale),
      );
      const ok = await showAppConfirm(
        `${t('balance', 'accountCloseConfirm')}\n\n${balanceLine}`,
      );
      if (!ok) return;
    }
    setSaving(true);
    try {
      await onSetClosed(initial.accountKey, closed);
      onClose();
    } catch (e) {
      const knownKey = e instanceof AccountSaveError ? SAVE_ERROR_KEYS[e.code] : undefined;
      setError(knownKey ? t('balance', knownKey) : t('addTx', 'saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const canSave = Boolean(name.trim()) && parseMoney(amount) !== null && !saving;

  return (
    <FormSheet
      title={t('balance', isCreateMode ? 'accountNewTitle' : 'accountEditTitle')}
      onClose={onClose}
      onSubmit={() => void handleSave()}
      submitLabel={isCreateMode ? t('addTx', 'create') : t('addTx', 'save')}
      cancelLabel={t('addTx', 'cancel')}
      submitDisabled={!canSave}
      error={error || undefined}
    >
      <div className={styles.heroCard} style={{ background: COLOR_BY_TONE[iconTone] }}>
        <AccountRowAvatar
          accountKey={previewAccountKey}
          iconTone={iconTone}
          section={section}
          iconKey={iconKey || null}
          cryptoSymbol={previewCryptoSymbol}
          glyphSize={24}
        />
        <div className={styles.heroInfo}>
          <span className={styles.heroName}>{name.trim() || t('balance', 'accountNewTitle')}</span>
          <span className={styles.heroCaption}>{group ? group.name : t('balance', SECTION_LABEL_KEYS[section])}</span>
        </div>
      </div>

      <div className={styles.group}>
        <label className={styles.row}>
          <span className={styles.rowLabel}>{t('accountEditor', 'fieldName')}</span>
          <input
            className={styles.rowField}
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={40}
            placeholder={t('accountEditor', SECTION_PLACEHOLDER_KEYS[section])}
            autoFocus={isCreateMode}
          />
        </label>

        <label className={styles.row}>
          <span className={styles.rowLabel}>{t('accountEditor', 'fieldAmount')}</span>
          <input
            className={styles.rowField}
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            inputMode="decimal"
          />
        </label>

        <label className={styles.row}>
          <span className={styles.rowLabel}>{t('accountEditor', 'fieldCurrency')}</span>
          <select
            className={`${styles.rowField} ${styles.rowSelect}`}
            value={currency}
            onChange={(e) => setCurrency(normalizeDenomination(e.target.value))}
          >
            {DENOMINATIONS.map((code) => (
              <option key={code} value={code}>
                {code === 'UAH' ? 'UAH (₴)' : code === 'PLN' ? 'PLN (zł)' : code === 'USD' ? 'USD ($)' : code}
              </option>
            ))}
          </select>
        </label>

        <label className={styles.row}>
          <span className={styles.rowLabel}>{t('accountEditor', 'fieldSection')}</span>
          <select
            className={`${styles.rowField} ${styles.rowSelect}`}
            value={sectionValue}
            onChange={(e) => handleSectionChange(e.target.value)}
          >
            {(Object.keys(SECTION_LABEL_KEYS) as Array<EditableAccount['section']>).map((key) => (
              <option key={key} value={key}>{t('balance', SECTION_LABEL_KEYS[key])}</option>
            ))}
            {groupOptions.map((g) => (
              <option key={g.id} value={`${GROUP_OPTION_PREFIX}${g.id}`}>{g.name}</option>
            ))}
          </select>
        </label>
      </div>

      {section === 'debt' ? (
        <>
          <div className={styles.segment} role="group" aria-label={t('balance', 'debtDirectionLabel')}>
            <button
              type="button"
              className={styles.segmentBtn}
              aria-pressed={debtDirection === 'owed_to_me'}
              disabled={flipsSign('debt', 'owed_to_me')}
              onClick={() => setDebtDirection('owed_to_me')}
            >
              {t('balance', 'debtDirectionOwedToMe')}
            </button>
            <button
              type="button"
              className={styles.segmentBtn}
              aria-pressed={debtDirection === 'owed_by_me'}
              disabled={flipsSign('debt', 'owed_by_me')}
              onClick={() => setDebtDirection('owed_by_me')}
            >
              {t('balance', 'debtDirectionOwedByMe')}
            </button>
          </div>
          {signLocked && initial.section === 'debt' ? (
            <p className={styles.groupCaption}>{t('balance', 'debtDirectionLocked')}</p>
          ) : null}
        </>
      ) : null}

      {isCreateMode && section === 'debt' && fundingAccounts.length > 0 ? (
        <div className={styles.group}>
          <label className={styles.row}>
            <span className={styles.rowLabel}>{fundingLabel}</span>
            <select
              className={`${styles.rowField} ${styles.rowSelect}`}
              value={fundingAccountKey}
              onChange={(e) => setFundingAccountKey(e.target.value)}
            >
              <option value="">{t('balance', 'debtFundingNone')}</option>
              {fundingAccounts.map((option) => (
                <option key={option.accountKey} value={option.accountKey}>
                  {option.name} · {option.primaryCurrency}
                </option>
              ))}
            </select>
          </label>
        </div>
      ) : null}

      <div>
        <p className={styles.blockLabel}>{t('balance', 'accountColorLabel')}</p>
        <div className={styles.colorRow}>
          {COLOR_OPTIONS.map((opt) => (
            <button
              key={opt.tone}
              type="button"
              className={`${styles.colorDot} ${iconTone === opt.tone ? styles.colorDotActive : ''}`}
              style={{ backgroundColor: opt.swatch }}
              onClick={() => setIconTone(opt.tone)}
              aria-label={t('accountEditor', opt.labelKey)}
              title={t('accountEditor', opt.labelKey)}
            />
          ))}
        </div>
      </div>

      <div>
        <p className={styles.blockLabel}>{t('balance', 'accountIconLabel')}</p>
        <div className={styles.iconGrid}>
          <button
            type="button"
            className={`${styles.iconOption} ${!iconKey ? styles.iconOptionActive : ''}`}
            onClick={() => setIconKey('')}
            aria-pressed={!iconKey}
            title={t('accountEditor', 'iconAuto')}
          >
            <Sparkles size={20} strokeWidth={2.2} />
          </button>
          {LUCIDE_PICKS.map((opt) => (
            <button
              key={opt.key}
              type="button"
              className={`${styles.iconOption} ${iconKey === opt.key ? styles.iconOptionActive : ''}`}
              onClick={() => setIconKey(opt.key)}
              aria-pressed={iconKey === opt.key}
              title={t('accountEditor', opt.labelKey)}
            >
              <AccountIconGlyph iconKey={opt.key} size={20} strokeWidth={2.2} />
            </button>
          ))}
        </div>
      </div>

      {!isCreateMode && onSetClosed ? (
        <button
          type="button"
          className={styles.secondaryRow}
          onClick={() => void handleSetClosed(!isClosed)}
          disabled={saving}
        >
          {t('balance', isClosed ? 'accountReopen' : 'accountClose')}
        </button>
      ) : null}

      {!isCreateMode && onSetClosed ? (
        <p className={styles.groupCaption}>
          {t('balance', isClosed ? 'accountReopenHint' : 'accountCloseHint')}
        </p>
      ) : null}

      {/* Видалити можна лише рахунок без жодної операції — тобто створений
          помилково. Решту закривають, інакше їхня історія лишилася б без рахунку. */}
      {!isCreateMode && onDelete && !hasOperations ? (
        <button
          type="button"
          className={styles.deleteRow}
          onClick={() => void handleDelete()}
          disabled={saving}
        >
          {t('history', 'delete')}
        </button>
      ) : null}
    </FormSheet>
  );
};

export default AccountEditSheet;
