import React, { useMemo, useState } from 'react';
import BottomSheet from './BottomSheet';
import CategoryGrid from './CategoryGrid';
import type { CatalogCategory } from '../../hooks/useCategoryCatalog';
import styles from './CategoryPickerSheet.module.css';

interface CategoryPickerSheetProps {
  open: boolean;
  title: string;
  categories: CatalogCategory[];
  selectedId: string;
  onSelect: (id: string) => void;
  onClose: () => void;
  closeLabel?: string;
  searchPlaceholder: string;
  emptyText: string;
}

/** Усі категорії сіткою, з пошуком за назвою. Вибір одразу закриває шторку. */
const CategoryPickerSheet: React.FC<CategoryPickerSheetProps> = ({
  open,
  title,
  categories,
  selectedId,
  onSelect,
  onClose,
  closeLabel,
  searchPlaceholder,
  emptyText,
}) => {
  const [query, setQuery] = useState('');

  const visible = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    if (!q) return categories;
    return categories.filter((c) => c.name.toLocaleLowerCase().includes(q));
  }, [categories, query]);

  const close = () => {
    setQuery('');
    onClose();
  };

  return (
    <BottomSheet open={open} title={title} onClose={close} closeLabel={closeLabel}>
      <input
        type="search"
        className={styles.search}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={searchPlaceholder}
        aria-label={searchPlaceholder}
        enterKeyHint="search"
      />
      {visible.length > 0 ? (
        <CategoryGrid
          categories={visible}
          selectedId={selectedId}
          onSelect={(id) => {
            setQuery('');
            onSelect(id);
          }}
        />
      ) : (
        <p className={styles.empty}>{emptyText}</p>
      )}
    </BottomSheet>
  );
};

export default CategoryPickerSheet;
