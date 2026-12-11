import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertCircle, ChevronRight, Plus } from 'lucide-react';
import { useTransactions } from '../context/TransactionContext';
import { useTranslation } from '../i18n/LanguageContext';
import { showAppAlert } from '../utils/notify';
import { usePortfolio } from '../context/PortfolioContext';
import HeroBalance from '../components/ui/HeroBalance';
import QuickActions from '../components/ui/QuickActions';
import RecentTransactions from '../components/ui/RecentTransactions';
import type { RangeFilter } from '../components/ui/RecentTransactions';
import { isWithinLastDays, localIsoDate } from '../utils/dateRanges';
import { useMissingFields } from '../hooks/useMissingFields';
import { isIncomplete } from '../utils/transactionCompleteness';
import { isBalanceCorrection, transactionAmountIn } from '../utils/transactionUtils';
import { openAccountsOnly } from '../utils/accountClosing';
import {
  computePortfolioMonthStartUahPln,
  computeWealthMonthChangePercent,

  portfolioNeedsCryptoHistory,
  priorNetInDisplayCurrency,
  type PortfolioRowInput,
} from '../utils/portfolioMonthChange';
import { normalizeDenomination } from '../utils/denomination';
import { useDenominationRates } from '../hooks/useDenominationRates';
import styles from './Dashboard.module.css';

type PortfolioWorth = { uah: number; pln: number };

const normalizeAccountRow = (row: Record<string, unknown>): PortfolioRowInput | null => {
  const accountKey = String(row.accountKey ?? '').trim().toLowerCase();
  if (!accountKey) return null;
  const primaryAmount = Number(row.primaryAmount);
  if (!Number.isFinite(primaryAmount)) return null;
  return {
    accountKey,
    section: String(row.section ?? ''),
    primaryAmount,
    primaryCurrency: normalizeDenomination(
      typeof row.primaryCurrency === 'string' ? row.primaryCurrency : undefined,
    ),
    subText: typeof row.subText === 'string' ? row.subText : null,
    debtDirection: row.debtDirection === 'owed_by_me' ? 'owed_by_me' : 'owed_to_me',
  };
};

const Dashboard: React.FC = () => {
  const navigate = useNavigate();
  const { t, displayCurrency, convertAmount } = useTranslation();
  const { transactions, deleteTransaction } = useTransactions();
  const { accounts, cryptoUsdHistory, refreshCryptoHistory } = usePortfolio();
  const { convert } = useDenominationRates();
  const [range, setRange] = useState<RangeFilter>('today');

  const inRange = useMemo(() => {
    const now = new Date();
    return (iso: string) => {
      const d = new Date(iso);
      if (range === 'today') return d.toDateString() === now.toDateString();
      if (range === 'week') {
        return isWithinLastDays(iso, 7, now);
      }
      if (range === 'month') {
        return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth();
      }
      if (range === 'year') return d.getFullYear() === now.getFullYear();
      return false;
    };
  }, [range]);

  const filtered = useMemo(
    () => transactions.filter((tx) => inRange(tx.date)),
    [transactions, inRange],
  );

  /**
   * Свіжі операції без рахунку чи з «Іншим». Головна показує лише сьогодні,
   * а бот і банк пишуть і вночі — без цього рядка такі записи помітно хіба
   * тоді, коли хтось сам відкриє історію. Старіші за місяць не рахуються:
   * давні «Інше» тут лише шуміли б, а в історії вони й так позначені.
   */
  const checkMissing = useMissingFields();
  const recentIncomplete = useMemo(() => {
    const since = new Date();
    since.setDate(since.getDate() - 30);
    const fromIso = localIsoDate(since);
    // Та сама межа, що й у фільтрі історії, куди веде цей рядок.
    const fromTime = new Date(`${fromIso}T00:00:00`).getTime();
    const count = transactions.filter(
      (tx) => new Date(tx.date).getTime() >= fromTime && isIncomplete(checkMissing(tx)),
    ).length;
    return { count, fromIso };
  }, [transactions, checkMissing]);

  // Підсумок рахується за той самий період, що показує фільтр під ним.
  // Раніше зверху була сума за весь час, а список — за «сьогодні».
  const summary = useMemo(() => {
    const totals = filtered.reduce(
      (acc, tx) => {
        // Корекція балансу не є ні доходом, ні витратою.
        if (isBalanceCorrection(tx)) return acc;
        // За курсом дня операції, а не сьогоднішнім. Crypto-denominated rows
        // are skipped when unpriced rather than counted as if one token were
        // one hryvnia.
        const amountInDisplay = transactionAmountIn(tx, displayCurrency, convert) ?? 0;
        if (tx.type === 'income') acc.income += amountInDisplay;
        else if (tx.type === 'expense') acc.expense += amountInDisplay;
        return acc;
      },
      { income: 0, expense: 0 },
    );

    return {
      totalIncome: totals.income,
      totalExpense: totals.expense,
      totalNet: totals.income - totals.expense,
    };
  }, [filtered, convert, displayCurrency]);

  /**
   * Закритий рахунок уже не в гаманці, тож і в капіталі його немає. Його
   * операції лишаються в історії — зникає з підрахунку лише сам залишок, і
   * форма закриття про це попереджає.
   */
  const openAccounts = useMemo(() => openAccountsOnly(accounts), [accounts]);

  const portfolioRows = useMemo<PortfolioRowInput[]>(() => {
    const rows: PortfolioRowInput[] = [];
    for (const row of openAccounts) {
      const normalized = normalizeAccountRow(row);
      if (normalized) rows.push(normalized);
    }
    return rows;
  }, [openAccounts]);

  const worth = useMemo<PortfolioWorth | null>(() => {
    if (openAccounts.length === 0) return null;
    let uah = 0;
    let pln = 0;
    for (const row of openAccounts) {
      const baseAmount = Number(row.primaryAmount);
      const section = String(row.section ?? '').trim().toLowerCase();
      const denomination = normalizeDenomination(
        typeof row.primaryCurrency === 'string' ? row.primaryCurrency : undefined,
      );
      if (!Number.isFinite(baseAmount)) continue;

      // Two buckets keep the "you also hold X" line meaningful for the two
      // currencies actually spent day to day. Anything else — USD, crypto — is
      // carried as its hryvnia equivalent, so the net total stays exact.
      const bucket: 'UAH' | 'PLN' = denomination === 'PLN' ? 'PLN' : 'UAH';
      const amount = denomination === bucket ? baseAmount : convert(baseAmount, denomination, bucket);
      // An unpriced crypto position is left out rather than counted as zero-value fiat.
      if (amount === null) continue;

      // A debt someone else owes me is a receivable asset; a debt I owe is a liability
      // and must reduce net worth instead of inflating it.
      const signedAmount = section === 'debt' && row.debtDirection === 'owed_by_me' ? -amount : amount;
      if (bucket === 'PLN') pln += signedAmount;
      else uah += signedAmount;
    }
    return { uah, pln };
  }, [openAccounts, convert]);

  const needsCryptoHistory = useMemo(
    () => portfolioNeedsCryptoHistory(portfolioRows),
    [portfolioRows],
  );

  useEffect(() => {
    if (needsCryptoHistory && !cryptoUsdHistory) {
      void refreshCryptoHistory();
    }
  }, [needsCryptoHistory, cryptoUsdHistory, refreshCryptoHistory]);

  const wealthMode = worth !== null;
  const usePlnMain = displayCurrency === 'PLN';
  const mainNet =
    wealthMode && worth
      ? convertAmount(worth.uah, 'UAH') + convertAmount(worth.pln, 'PLN')
      : summary.totalNet;
  const mainAmountCurrency = displayCurrency;
  const wealthOther =
    worth && wealthMode
      ? (() => {
          const { uah, pln } = worth;
          if (usePlnMain && uah > 0) return { amount: uah, currency: 'UAH' as const };
          if (!usePlnMain && pln > 0) return { amount: pln, currency: 'PLN' as const };
          return undefined;
        })()
      : undefined;

  const wealthMonthChangePct = useMemo(() => {
    if (!worth || !portfolioRows || portfolioRows.length === 0) return null;
    const needsHist = portfolioNeedsCryptoHistory(portfolioRows);
    if (needsHist && !cryptoUsdHistory) return null;
    const priorBuckets = computePortfolioMonthStartUahPln({
      accounts: portfolioRows,
      transactions,
      convertAmount,
      cryptoHistory: needsHist ? cryptoUsdHistory : null,
    });
    if (!priorBuckets) return null;
    const priorNet = priorNetInDisplayCurrency(priorBuckets, convertAmount);
    const main =
      convertAmount(worth.uah, 'UAH') + convertAmount(worth.pln, 'PLN');
    return computeWealthMonthChangePercent(main, priorNet);
  }, [worth, portfolioRows, cryptoUsdHistory, transactions, convertAmount]);

  return (
    <div className={styles.container}>
      <button
        type="button"
        className={styles.fabAdd}
        onClick={() => navigate('/add')}
        aria-label={t('dashboard', 'addTransaction')}
      >
        <Plus size={34} strokeWidth={2.4} />
      </button>

      <div className={styles.content}>
        <HeroBalance
          net={mainNet}
          income={summary.totalIncome}
          expense={summary.totalExpense}
          onOpenDetails={() => navigate('/accounts')}
          wealthMode={wealthMode}
          mainAmountCurrency={wealthMode ? mainAmountCurrency : 'UAH'}
          wealthOther={
            wealthMode && wealthOther && wealthOther.currency !== 'UAH' ? wealthOther : undefined
          }
          wealthMonthChangePct={wealthMode ? wealthMonthChangePct : null}
          showTapHint={false}
        />

        <QuickActions />

        {recentIncomplete.count > 0 ? (
          <button
            type="button"
            className={styles.missingNotice}
            onClick={() => navigate(`/history?missing=1&from=${recentIncomplete.fromIso}`)}
          >
            <AlertCircle size={18} strokeWidth={2.2} aria-hidden="true" />
            <span className={styles.missingNoticeText}>
              {t('dashboard', 'missingNotice').replace('{count}', String(recentIncomplete.count))}
            </span>
            <ChevronRight size={18} strokeWidth={2.2} aria-hidden="true" />
          </button>
        ) : null}

        <RecentTransactions
          transactions={filtered}
          onDelete={async (id) => {
            const ok = await deleteTransaction(id);
            if (!ok) showAppAlert(t('addTx', 'saveFailed'));
          }}
          onEdit={(id) => navigate(`/add?edit=${id}`)}
          filter={range}
          onFilterChange={setRange}
          showFilter={false}
          showSeeAll={false}
          onTitleClick={() => navigate('/history')}
          // Порожньо лише сьогодні, а не взагалі: «додайте першу» тут звучало
          // як «у вас нічого немає» навіть для людини з роками історії.
          emptyText={
            range === 'today' && transactions.length > 0 ? t('dashboard', 'emptyToday') : undefined
          }
        />

        <div className={styles.spacer} />
      </div>
    </div>
  );
};

export default Dashboard;
