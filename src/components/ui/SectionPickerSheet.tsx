import React from 'react';
import { Banknote, Coins, CreditCard, FolderPlus, HandCoins, Pencil, TrendingUp, Wallet } from 'lucide-react';
import BottomSheet from './BottomSheet';
import { useTranslation } from '../../i18n/LanguageContext';
import type { AccountGroup } from '../../utils/accountGroups';
import styles from './SectionPickerSheet.module.css';

export type PickableSection = 'bank' | 'cash' | 'crypto' | 'stocks' | 'debt';

/** Підписи беруться з тих самих ключів, що й розділи гаманця. */
const SECTIONS: Array<{
  id: PickableSection;
  labelKey: 'sectionBank' | 'sectionCash' | 'sectionCrypto' | 'sectionStocks' | 'sectionDebt';
  Icon: React.FC<{ size: number; strokeWidth: number }>;
  colorClass: string;
}> = [
  { id: 'bank',   labelKey: 'sectionBank',   Icon: CreditCard, colorClass: styles.tileBank   },
  { id: 'cash',   labelKey: 'sectionCash',   Icon: Banknote,   colorClass: styles.tileCash   },
  { id: 'crypto', labelKey: 'sectionCrypto', Icon: Coins,      colorClass: styles.tileCrypto },
  { id: 'stocks', labelKey: 'sectionStocks', Icon: TrendingUp, colorClass: styles.tileStocks },
  { id: 'debt',   labelKey: 'sectionDebt',   Icon: HandCoins,  colorClass: styles.tileDebt   },
];

interface SectionPickerSheetProps {
  open: boolean;
  onClose: () => void;
  onSelect: (section: PickableSection) => void;
  /** Свої групи: плитка кожної відкриває новий рахунок у ній. */
  groups?: readonly AccountGroup[];
  onSelectGroup?: (groupId: string) => void;
  onCreateGroup?: () => void;
  onEditGroup?: (group: AccountGroup) => void;
}

const SectionPickerSheet: React.FC<SectionPickerSheetProps> = ({
  open,
  onClose,
  onSelect,
  groups = [],
  onSelectGroup,
  onCreateGroup,
  onEditGroup,
}) => {
  const { t } = useTranslation();

  return (
    <BottomSheet
      open={open}
      title={t('balance', 'accountTypeTitle')}
      onClose={onClose}
      closeLabel={t('addTx', 'cancel')}
    >
      <div className={styles.grid}>
        {SECTIONS.map(({ id, labelKey, Icon, colorClass }) => (
          <button
            key={id}
            type="button"
            className={`${styles.tile} ${colorClass}`}
            onClick={() => { onClose(); onSelect(id); }}
          >
            <Icon size={28} strokeWidth={1.8} />
            <span className={styles.tileLabel}>{t('balance', labelKey)}</span>
          </button>
        ))}
        {groups.map((group) => (
          <div key={group.id} className={styles.tileWrap}>
            <button
              type="button"
              className={styles.tile}
              style={{ background: `${group.color}24`, color: group.color }}
              onClick={() => { onClose(); onSelectGroup?.(group.id); }}
            >
              <Wallet size={28} strokeWidth={1.8} aria-hidden="true" />
              <span className={styles.tileLabel}>{group.name}</span>
            </button>
            {onEditGroup ? (
              <button
                type="button"
                className={styles.tileEdit}
                style={{ color: group.color }}
                aria-label={`${t('balance', 'customGroupEdit')} ${group.name}`}
                onClick={() => { onClose(); onEditGroup(group); }}
              >
                <Pencil size={14} strokeWidth={2.4} />
              </button>
            ) : null}
          </div>
        ))}
        {onCreateGroup ? (
          <button
            type="button"
            className={`${styles.tile} ${styles.tileAdd}`}
            onClick={() => { onClose(); onCreateGroup(); }}
          >
            <FolderPlus size={28} strokeWidth={1.8} aria-hidden="true" />
            <span className={styles.tileLabel}>{t('balance', 'customGroupAdd')}</span>
          </button>
        ) : null}
      </div>
    </BottomSheet>
  );
};

export default SectionPickerSheet;
