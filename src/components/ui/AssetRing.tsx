import React, { useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { useTranslation } from '../../i18n/LanguageContext';
import { formatCurrency } from '../../utils/formatters';
import { usePersistedHiddenIds } from '../../hooks/usePersistedHiddenIds';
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

/* Геометрія кільця у власних одиницях viewBox; на екрані SVG масштабується CSS. */
const VIEW = 248;
const CENTER = VIEW / 2;
const RADIUS = 100;
const THICKNESS = 22;
const SELECTED_THICKNESS = THICKNESS + 10;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
/* Проміжок між сегментами. Заокруглені кінці виступають за дугу на пів товщини з
   кожного боку, тож щоб між ними лишалось GAP, дугу вкорочуємо ще на товщину. */
const GAP = 4;
const CUT = GAP + THICKNESS;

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

  const cut = visibleSegments.length > 1 ? CUT : 0;
  let acc = 0;
  const arcs = visibleTotal > 0
    ? visibleSegments.map((segment) => {
        const share = segment.amount / visibleTotal;
        const start = acc;
        acc += share;
        const isPicked = picked?.id === segment.id;
        return {
          id: segment.id,
          color: segment.color,
          dash: `${Math.max(share * CIRCUMFERENCE - cut, 0.01)} ${CIRCUMFERENCE}`,
          offset: -(start * CIRCUMFERENCE + cut / 2),
          width: isPicked ? SELECTED_THICKNESS : THICKNESS,
          dimmed: picked !== null && !isPicked,
        };
      })
    : [];

  const centerValue = picked
    ? formatCurrency(picked.amount, locale, displayCurrency)
    : visibleTotal > 0
      ? formatCurrency(visibleTotal, locale, displayCurrency)
      : '—';

  return (
    <div className={styles.card}>
      <div className={styles.donut}>
        <svg className={styles.ring} viewBox={`0 0 ${VIEW} ${VIEW}`} aria-hidden="true">
          <circle className={styles.track} cx={CENTER} cy={CENTER} r={RADIUS} strokeWidth={THICKNESS} />
          {arcs.map((arc) => (
            <circle
              key={arc.id}
              className={`${styles.arc} ${arc.dimmed ? styles.arcDimmed : ''}`}
              cx={CENTER}
              cy={CENTER}
              r={RADIUS}
              stroke={arc.color}
              strokeWidth={arc.width}
              strokeDasharray={arc.dash}
              strokeDashoffset={arc.offset}
              transform={`rotate(-90 ${CENTER} ${CENTER})`}
              onClick={() => pick(arc.id)}
            />
          ))}
        </svg>

        <div className={styles.center} data-testid="asset-ring-center">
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
        </div>
      </div>

      <p className={styles.note}>
        {hiddenCount > 0
          ? t('balance', 'accountsRingHidden').replace('{count}', String(hiddenCount))
          : t('balance', 'accountsRingHint')}
      </p>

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
                <span className={styles.legendNumbers}>
                  <span className={styles.legendValue}>
                    {formatCurrency(seg.amount, locale, displayCurrency)}
                  </span>
                  <span className={styles.legendPercent}>
                    {!isHidden && visibleTotal > 0 ? formatShare(seg.amount, visibleTotal) : '—'}
                  </span>
                </span>
              </button>
              <button
                type="button"
                className={styles.legendEye}
                onClick={() => toggleVisibility(seg.id)}
                aria-label={`${t('stats', isHidden ? 'showCategory' : 'hideCategory')}: ${seg.label}`}
                title={t('stats', isHidden ? 'showCategory' : 'hideCategory')}
              >
                {isHidden ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
};

export default AssetRing;
