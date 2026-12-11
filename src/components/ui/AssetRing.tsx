import React, { useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { useTranslation } from '../../i18n/LanguageContext';
import { formatCurrency } from '../../utils/formatters';
import { usePersistedHiddenIds } from '../../hooks/usePersistedHiddenIds';
import DonutRing from './DonutRing';
import styles from './AssetRing.module.css';

interface AssetSegment {
  id: string;
  label: string;
  amount: number;
  color: string;
}

interface AssetRingProps {
  segments: AssetSegment[];
}

const formatShare = (part: number, total: number): string => `${Math.round((part / total) * 100)}%`;

const AssetRing: React.FC<AssetRingProps> = ({ segments }) => {
  const { t, locale, displayCurrency } = useTranslation();
  const { hiddenIds, toggleHidden } = usePersistedHiddenIds('denga.accounts.hiddenSections.v1');
  const [pickedId, setPickedId] = useState<string | null>(null);

  const visibleSegments = segments.filter((segment) => !hiddenIds.has(segment.id));
  const visibleTotal = visibleSegments.reduce((sum, segment) => sum + segment.amount, 0);
  const hiddenCount = segments.length - visibleSegments.length;
  // Вибір тримається, лише доки сегмент є на кільці: прихований чи зниклий рахунок його знімає.
  const picked = visibleTotal > 0 ? visibleSegments.find((segment) => segment.id === pickedId) ?? null : null;

  const pick = (id: string) => {
    if (hiddenIds.has(id)) return;
    setPickedId((current) => (current === id ? null : id));
  };

  const toggleVisibility = (id: string) => {
    // Схований сегмент перестає бути вибраним: інакше, показаний знову, він
    // повертався б уже виділеним, хоча людина його не вибирала.
    if (!hiddenIds.has(id) && pickedId === id) setPickedId(null);
    toggleHidden(id);
  };

  const centerValue = picked
    ? formatCurrency(picked.amount, locale, displayCurrency)
    : visibleTotal > 0
      ? formatCurrency(visibleTotal, locale, displayCurrency)
      : '—';

  return (
    <div className={styles.card}>
      <DonutRing segments={visibleSegments} pickedId={picked?.id ?? null} onPick={pick}>
        {picked ? (
          <span className={styles.centerLabel}>
            <span className={styles.centerDot} style={{ backgroundColor: picked.color }} />
            <span className={styles.centerName}>{picked.label}</span>
          </span>
        ) : (
          <span className={styles.centerCaption}>{t('balance', 'accountsTotalAssets')}</span>
        )}
        <span className={styles.centerValue} style={{ ['--value-len' as string]: centerValue.length }}>
          {centerValue}
        </span>
        {picked && (
          <span className={styles.centerShare}>
            {formatShare(picked.amount, visibleTotal)} {t('balance', 'accountsRingShare')}
          </span>
        )}
      </DonutRing>

      {hiddenCount > 0 && (
        <p className={styles.note}>
          {t('balance', 'accountsRingHidden').replace('{count}', String(hiddenCount))}
        </p>
      )}

      <ul className={styles.legendList}>
        {segments.map((seg) => {
          const isHidden = hiddenIds.has(seg.id);
          const isPicked = picked?.id === seg.id;
          return (
            <li
              key={seg.id}
              className={[
                styles.legendItem,
                isHidden ? styles.legendItemHidden : '',
                isPicked ? styles.legendItemPicked : '',
              ].join(' ')}
            >
              <button
                type="button"
                className={styles.legendRow}
                onClick={() => pick(seg.id)}
                aria-pressed={isPicked}
                disabled={isHidden}
              >
                <span className={styles.legendDot} style={{ backgroundColor: seg.color }} />
                <span className={styles.legendName}>{seg.label}</span>
                <span className={styles.legendPercent}>
                  {!isHidden && visibleTotal > 0 ? formatShare(seg.amount, visibleTotal) : '—'}
                </span>
                <span className={styles.legendValue}>
                  {formatCurrency(seg.amount, locale, displayCurrency)}
                </span>
              </button>
              <button
                type="button"
                className={styles.legendEye}
                onClick={() => toggleVisibility(seg.id)}
                aria-label={`${t('stats', isHidden ? 'showCategory' : 'hideCategory')}: ${seg.label}`}
                title={t('stats', isHidden ? 'showCategory' : 'hideCategory')}
              >
                {isHidden ? <EyeOff size={17} /> : <Eye size={17} />}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
};

export default AssetRing;
