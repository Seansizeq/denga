import React from 'react';
import { ChevronRight } from 'lucide-react';
import { getCategoryIcon } from '../../constants/categoryIcons';
import type { CatalogCategory } from '../../hooks/useCategoryCatalog';
import styles from './CategoryChips.module.css';

interface CategoryChipsProps {
  /** Найчастіші категорії, вже впорядковані; вибрана серед них. */
  categories: CatalogCategory[];
  selectedId: string;
  onSelect: (id: string) => void;
  /** Відкриває шторку з усіма категоріями. */
  onShowAll: () => void;
  showAllLabel: string;
  /** Вибрано «Інше» чи невідому категорію — підсвітити, як рядок, якого бракує. */
  missing?: boolean;
}

const CategoryChips: React.FC<CategoryChipsProps> = ({
  categories,
  selectedId,
  onSelect,
  onShowAll,
  showAllLabel,
  missing = false,
}) => (
  <div className={`${styles.chips} ${missing ? styles.missing : ''}`}>
    {categories.map((category) => {
      const Icon = getCategoryIcon(category.icon, category.isCustom ? 'Tag' : 'Circle');
      const selected = category.id === selectedId;
      return (
        <button
          key={category.id}
          type="button"
          className={`${styles.chip} ${selected ? styles.selected : ''}`}
          aria-pressed={selected}
          onClick={() => onSelect(category.id)}
        >
          <span className={styles.icon} aria-hidden="true">
            <Icon size={15} color={category.color} strokeWidth={2} />
          </span>
          <span className={styles.name}>{category.name}</span>
        </button>
      );
    })}
    <button type="button" className={`${styles.chip} ${styles.all}`} onClick={onShowAll}>
      {showAllLabel}
      <ChevronRight size={16} strokeWidth={2} aria-hidden="true" />
    </button>
  </div>
);

export default CategoryChips;
