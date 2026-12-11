import React, { useMemo, useState } from 'react';
import { ChevronRight, Eye, EyeOff } from 'lucide-react';
import { useTranslation } from '../../i18n/LanguageContext';
import { formatCurrency } from '../../utils/formatters';
import type { CategoryBudget } from '../../api/client';
import type { CategoryTotal } from '../../hooks/useStatsAggregates';
import { usePersistedHiddenIds } from '../../hooks/usePersistedHiddenIds';
import DonutRing from '../ui/DonutRing';
import { resolveCategoryDisplay } from './categoryDisplay';
import styles from '../../pages/Stats.module.css';

interface StatsCategoryChartProps {
  byCategory: CategoryTotal[];
  transactionCount: number;
  budgets: CategoryBudget[];
  showBudgets: boolean;
  onCategoryClick?: (categoryId: string) => void;
  onManageBudgets?: () => void;
}

const StatsCategoryChart: React.FC<StatsCategoryChartProps> = ({
  byCategory,
  transactionCount,
  budgets,
  showBudgets,
  onCategoryClick,
  onManageBudgets,
}) => {
  const { t, locale, displayCurrency, convertAmount } = useTranslation();
  const { hiddenIds, toggleHidden } = usePersistedHiddenIds('denga.stats.hiddenCategories.v1');

  const rows = useMemo(
    () =>
      byCategory.map((row) => {
        const display = resolveCategoryDisplay(row.id, t);
        return { ...row, color: display.color, name: display.name };
      }),
    [byCategory, t],
  );

  const visibleRows = rows.filter((row) => !hiddenIds.has(row.id));
  const total = visibleRows.reduce((sum, row) => sum + row.total, 0);
  const visibleTransactionCount =
    hiddenIds.size === 0 ? transactionCount : visibleRows.reduce((sum, row) => sum + row.count, 0);
  const topRow = visibleRows[0];
  const topPercent = total > 0 && topRow ? Math.round((topRow.total / total) * 100) : 0;

  // Тап по дузі показує її категорію в центрі; рядок легенди, як і раніше, веде в історію.
  const [pickedId, setPickedId] = useState<string | null>(null);
  const picked = total > 0 ? visibleRows.find((row) => row.id === pickedId) ?? null : null;
  const pickArc = (id: string) => setPickedId((current) => (current === id ? null : id));
  const toggleVisibility = (id: string) => {
    // Схована категорія перестає бути вибраною: показана знову, вона не повертається виділеною.
    if (!hiddenIds.has(id) && pickedId === id) setPickedId(null);
    toggleHidden(id);
  };
  const pickedAmount = picked ? formatCurrency(picked.total, locale, displayCurrency) : '';

  return (
    <div className={styles.chartCard}>
      <div className={styles.donutWrap}>
        <DonutRing
          segments={visibleRows.map((row) => ({ id: row.id, amount: row.total, color: row.color }))}
          pickedId={picked?.id ?? null}
          onPick={pickArc}
        >
          {picked ? (
            <>
              <span className={styles.donutLabel}>
                <span className={styles.donutLabelDot} style={{ backgroundColor: picked.color }} />
                {picked.name}
              </span>
              <span className={styles.donutAmount} style={{ ['--value-len' as string]: pickedAmount.length }}>
                {pickedAmount}
              </span>
              <span className={styles.donutSubLabel}>
                {Math.round((picked.total / total) * 100)}% · {picked.count} {t('stats', 'transactions')}
              </span>
            </>
          ) : (
            <>
              <span className={styles.donutValue}>{topRow ? `${topPercent}%` : '0%'}</span>
              {topRow && <span className={styles.donutLabel}>{topRow.name}</span>}
              <span className={styles.donutSubLabel}>
                {visibleRows.length} {t('stats', 'categoriesWord')} · {visibleTransactionCount}{' '}
                {t('stats', 'transactions')}
              </span>
            </>
          )}
        </DonutRing>
      </div>

      <ul className={styles.legendList}>
        {rows.map((row) => {
          const isHidden = hiddenIds.has(row.id);
          const budget = showBudgets ? budgets.find((b) => b.categoryId === row.id) : undefined;
          const limit = budget ? convertAmount(budget.monthlyLimit, budget.currency) : 0;
          const ratio = limit > 0 ? row.total / limit : 0;
          const overBudget = ratio > 1;
          const nearBudget = ratio > 0.9 && ratio <= 1;

          return (
            <li
              key={row.id}
              className={[
                styles.legendItem,
                isHidden ? styles.legendItemHidden : '',
                picked?.id === row.id ? styles.legendItemPicked : '',
              ].join(' ')}
            >
              <div className={styles.legendTopRow}>
                <button
                  type="button"
                  className={styles.legendRow}
                  onClick={onCategoryClick ? () => onCategoryClick(row.id) : undefined}
                  disabled={!onCategoryClick}
                >
                  <span className={styles.legendLeft}>
                    <span className={styles.legendDot} style={{ backgroundColor: row.color }} />
                    <span className={styles.legendName}>{row.name}</span>
                  </span>
                  <span className={styles.legendRight}>
                    <span className={styles.legendPercent}>
                      {!isHidden && total ? `${Math.round((row.total / total) * 100)}%` : '—'}
                    </span>
                    <span className={styles.legendValue}>{formatCurrency(row.total, locale, displayCurrency)}</span>
                    {onCategoryClick && <ChevronRight size={14} className={styles.legendChevron} />}
                  </span>
                </button>
                <button
                  type="button"
                  className={styles.legendVisibilityBtn}
                  onClick={() => toggleVisibility(row.id)}
                  aria-label={`${t('stats', isHidden ? 'showCategory' : 'hideCategory')}: ${row.name}`}
                  title={t('stats', isHidden ? 'showCategory' : 'hideCategory')}
                >
                  {isHidden ? <EyeOff size={17} /> : <Eye size={17} />}
                </button>
              </div>
              {budget && limit > 0 && (
                <div className={styles.budgetRow}>
                  <span className={styles.budgetTrack}>
                    <span
                      className={`${styles.budgetFill} ${
                        overBudget ? styles.budgetOver : nearBudget ? styles.budgetNear : ''
                      }`}
                      style={{ width: `${Math.min(ratio * 100, 100)}%` }}
                    />
                  </span>
                  <span className={`${styles.budgetText} ${overBudget ? styles.budgetOverText : ''}`}>
                    {formatCurrency(row.total, locale, displayCurrency)} / {formatCurrency(limit, locale, displayCurrency)}
                  </span>
                </div>
              )}
            </li>
          );
        })}
      </ul>

      {showBudgets && onManageBudgets && (
        <button type="button" className={styles.manageBudgetsBtn} onClick={onManageBudgets}>
          {t('stats', 'manageBudgets')}
          <ChevronRight size={15} />
        </button>
      )}
    </div>
  );
};

export default StatsCategoryChart;
