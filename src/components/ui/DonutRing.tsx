import React from 'react';
import styles from './DonutRing.module.css';

export interface DonutRingSegment {
  id: string;
  amount: number;
  color: string;
}

interface DonutRingProps {
  /** Лише ті сегменти, що лягають на кільце: сховані сюди не передають. */
  segments: DonutRingSegment[];
  pickedId: string | null;
  onPick: (id: string) => void;
  /** Те, що стоїть у дірці бублика. */
  children: React.ReactNode;
}

/* Геометрія у власних одиницях viewBox; на екрані SVG масштабується CSS. */
const VIEW = 248;
const CENTER = VIEW / 2;
const RADIUS = 104;
const THICKNESS = 26;
const PICKED_THICKNESS = THICKNESS + 12;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
/* Проміжок між сегментами. Заокруглені кінці виступають за дугу на пів товщини з
   кожного боку, тож щоб між ними лишалось GAP, дугу вкорочуємо ще на товщину. */
const GAP = 5;
const CUT = GAP + THICKNESS;

const DonutRing: React.FC<DonutRingProps> = ({ segments, pickedId, onPick, children }) => {
  const total = segments.reduce((sum, segment) => sum + segment.amount, 0);
  const picked = segments.some((segment) => segment.id === pickedId) ? pickedId : null;
  const cut = segments.length > 1 ? CUT : 0;

  let acc = 0;
  const arcs = total > 0
    ? segments.map((segment) => {
        const share = segment.amount / total;
        const start = acc;
        acc += share;
        return {
          ...segment,
          dash: `${Math.max(share * CIRCUMFERENCE - cut, 0.01)} ${CIRCUMFERENCE}`,
          offset: -(start * CIRCUMFERENCE + cut / 2),
          isPicked: picked === segment.id,
        };
      })
    : [];

  return (
    <div className={styles.donut}>
      <svg className={styles.ring} viewBox={`0 0 ${VIEW} ${VIEW}`} aria-hidden="true">
        <circle className={styles.track} cx={CENTER} cy={CENTER} r={RADIUS} strokeWidth={THICKNESS} />
        {arcs.map((arc) => (
          <circle
            key={arc.id}
            className={`${styles.arc} ${picked && !arc.isPicked ? styles.arcDimmed : ''}`}
            cx={CENTER}
            cy={CENTER}
            r={RADIUS}
            stroke={arc.color}
            strokeWidth={arc.isPicked ? PICKED_THICKNESS : THICKNESS}
            strokeDasharray={arc.dash}
            strokeDashoffset={arc.offset}
            transform={`rotate(-90 ${CENTER} ${CENTER})`}
            onClick={() => onPick(arc.id)}
          />
        ))}
      </svg>
      <div className={styles.center} data-testid="donut-ring-center">
        {children}
      </div>
    </div>
  );
};

export default DonutRing;
