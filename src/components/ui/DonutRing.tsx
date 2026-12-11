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
const PICKED_EXTRA = 10;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
const GAP = 5;
/* Штрих нульової довжини браузер може не намалювати зовсім, тож хоч крихта лишається. */
const MIN_DASH = 0.01;

interface ArcLayoutOptions {
  circumference: number;
  thickness: number;
  /** Чистий проміжок між фарбою сусідніх дуг. */
  gap: number;
  /** На скільки товща вибрана дуга. */
  pickedExtra: number;
  pickedIndex?: number;
}

export interface DonutArcLayout {
  /** Де починається штрих (без заокругленого кінця), в одиницях довжини кола. */
  start: number;
  length: number;
  round: boolean;
  picked: boolean;
}

/* Наскільки (частка кола) дуга може відхилитися від справжньої частки, перш ніж
   заокруглені кінці поступляться прямим. */
const MAX_SHARE_DRIFT = 0.08;

/** Ділить коло пропорційно, але жодна дуга не отримує менше за `minSlot`. */
const fillSlots = (amounts: number[], C: number, minSlot: number): number[] => {
  const n = amounts.length;
  const fixed = amounts.map(() => false);
  let slots: number[] = [];
  // Дрібним — мінімальне місце, решту кола ділимо пропорційно; доки ще хтось
  // після поділу опиняється нижче мінімуму, переводимо й його в дрібні.
  for (;;) {
    const fixedCount = fixed.filter(Boolean).length;
    const free = C - fixedCount * minSlot;
    const restTotal = amounts.reduce((sum, amount, i) => (fixed[i] ? sum : sum + amount), 0);
    slots = amounts.map((amount, i) => {
      if (fixed[i]) return minSlot;
      return restTotal > 0 ? (amount / restTotal) * free : free / (n - fixedCount);
    });
    let changed = false;
    slots.forEach((slot, i) => {
      if (!fixed[i] && slot < minSlot - 1e-9) {
        fixed[i] = true;
        changed = true;
      }
    });
    if (!changed) return slots;
  }
};

/**
 * Розкладає дуги по колу так, щоб жодна не налазила на сусідню.
 *
 * Пропорційно поділене коло дає дрібній категорії дугу майже нульової довжини, а
 * заокруглені кінці все одно малюють на її місці кружок завширшки з кільце — і
 * десяток таких кружків лягає один на одного. Тож кожна дуга отримує щонайменше
 * місце на свої кінці, проміжок і короткий штрих, а великі поступаються їм.
 * Коли ж через це кільце почало б брехати про частки (десяток дрібних забрали б
 * пів кола), кінці стають прямими: їм місце не потрібне, лише проміжок.
 */
export const layoutDonutArcs = (amounts: number[], options: ArcLayoutOptions): DonutArcLayout[] => {
  const { circumference: C, thickness, gap, pickedExtra, pickedIndex } = options;
  const n = amounts.length;
  const total = amounts.reduce((sum, amount) => sum + amount, 0);
  if (n === 0 || total <= 0) return [];
  if (n === 1) return [{ start: 0, length: C, round: true, picked: pickedIndex === 0 }];

  // Найкоротший штрих дорівнює потовщенню вибраної дуги: вкоротивши його на це
  // потовщення, її товщі кінці лишаються у своєму місці.
  let round = true;
  let cut = gap + thickness;
  let slots: number[] | null = null;
  const roundMinSlot = cut + pickedExtra + MIN_DASH;
  if (n * roundMinSlot <= C) {
    const candidate = fillSlots(amounts, C, roundMinSlot);
    const drift = Math.max(...candidate.map((slot, i) => Math.abs(slot / C - amounts[i] / total)));
    if (drift <= MAX_SHARE_DRIFT) slots = candidate;
  }
  if (!slots) {
    round = false;
    cut = gap;
    slots = fillSlots(amounts, C, Math.min(gap + 3, C / n));
  }

  let acc = 0;
  return slots.map((slot, i) => {
    const picked = pickedIndex === i;
    const shrink = round && picked ? pickedExtra : 0;
    const arc = {
      start: acc + cut / 2 + shrink / 2,
      length: Math.max(slot - cut - shrink, MIN_DASH),
      round,
      picked,
    };
    acc += slot;
    return arc;
  });
};

const DonutRing: React.FC<DonutRingProps> = ({ segments, pickedId, onPick, children }) => {
  const pickedIndex = segments.findIndex((segment) => segment.id === pickedId);
  const picked = pickedIndex >= 0;
  const layout = layoutDonutArcs(
    segments.map((segment) => segment.amount),
    {
      circumference: CIRCUMFERENCE,
      thickness: THICKNESS,
      gap: GAP,
      pickedExtra: PICKED_EXTRA,
      pickedIndex: picked ? pickedIndex : undefined,
    },
  );
  const arcs = layout.map((arc, i) => ({ ...arc, id: segments[i].id, color: segments[i].color }));

  return (
    <div className={styles.donut}>
      <svg className={styles.ring} viewBox={`0 0 ${VIEW} ${VIEW}`} aria-hidden="true">
        <circle className={styles.track} cx={CENTER} cy={CENTER} r={RADIUS} strokeWidth={THICKNESS} />
        {arcs.map((arc) => (
          <circle
            key={arc.id}
            className={`${styles.arc} ${picked && !arc.picked ? styles.arcDimmed : ''}`}
            cx={CENTER}
            cy={CENTER}
            r={RADIUS}
            stroke={arc.color}
            strokeWidth={arc.picked ? THICKNESS + PICKED_EXTRA : THICKNESS}
            strokeLinecap={arc.round ? 'round' : 'butt'}
            strokeDasharray={`${arc.length} ${CIRCUMFERENCE}`}
            strokeDashoffset={-arc.start}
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
