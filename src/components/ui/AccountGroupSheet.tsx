import React, { useState } from 'react';
import { useTranslation } from '../../i18n/LanguageContext';
import { AccountGroupSaveError, type AccountGroupInput } from '../../api/accountGroups';
import { ACCOUNT_GROUP_COLORS } from '../../constants/accountGroupColors';
import type { AccountGroup } from '../../utils/accountGroups';
import { showAppConfirm } from '../../utils/notify';
import FormSheet from './FormSheet';
import styles from './FormSheet.module.css';

const ERROR_KEYS: Record<string, 'customGroupErrorNameTaken' | 'customGroupErrorLimit' | 'customGroupErrorName'> = {
  ACCOUNT_GROUP_NAME_TAKEN: 'customGroupErrorNameTaken',
  ACCOUNT_GROUP_LIMIT: 'customGroupErrorLimit',
  ACCOUNT_GROUP_NAME: 'customGroupErrorName',
};

interface AccountGroupSheetProps {
  /** `null` — нова група. */
  group: AccountGroup | null;
  /** Скільки рахунків у групі: підтвердження видалення каже, куди вони підуть. */
  accountCount: number;
  onClose: () => void;
  onSave: (input: AccountGroupInput) => Promise<void>;
  onDelete?: () => Promise<void>;
}

/** Своя група рахунків: назва й колір. Видалення рахунки не чіпає. */
const AccountGroupSheet: React.FC<AccountGroupSheetProps> = ({ group, accountCount, onClose, onSave, onDelete }) => {
  const { t } = useTranslation();
  const [name, setName] = useState(() => group?.name ?? '');
  const [color, setColor] = useState<string>(() => group?.color ?? ACCOUNT_GROUP_COLORS[0]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const describe = (e: unknown) => {
    const key = e instanceof AccountGroupSaveError ? ERROR_KEYS[e.code] : undefined;
    return key ? t('balance', key) : t('addTx', 'saveFailed');
  };

  const handleSave = async () => {
    setSaving(true);
    setError('');
    try {
      await onSave({ name: name.trim(), color });
    } catch (e) {
      setError(describe(e));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!onDelete) return;
    const ok = await showAppConfirm(t('balance', 'customGroupDeleteConfirm').replace('{count}', String(accountCount)));
    if (!ok) return;
    setSaving(true);
    setError('');
    try {
      await onDelete();
    } catch (e) {
      setError(describe(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormSheet
      title={t('balance', group ? 'customGroupEdit' : 'customGroupNew')}
      onClose={onClose}
      onSubmit={() => void handleSave()}
      submitLabel={group ? t('addTx', 'save') : t('addTx', 'create')}
      cancelLabel={t('addTx', 'cancel')}
      submitDisabled={!name.trim() || saving}
      error={error || undefined}
    >
      <div className={styles.group}>
        <label className={styles.row}>
          <span className={styles.rowLabel}>{t('balance', 'customGroupName')}</span>
          <input
            className={styles.rowField}
            aria-label={t('balance', 'customGroupName')}
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={40}
            autoFocus={!group}
          />
        </label>
      </div>

      <div>
        <p className={styles.blockLabel}>{t('balance', 'customGroupColor')}</p>
        <div className={styles.colorRow}>
          {ACCOUNT_GROUP_COLORS.map((swatch, index) => (
            <button
              key={swatch}
              type="button"
              className={`${styles.colorDot} ${color === swatch ? styles.colorDotActive : ''}`}
              style={{ backgroundColor: swatch }}
              onClick={() => setColor(swatch)}
              aria-pressed={color === swatch}
              aria-label={`${t('balance', 'customGroupColor')} ${index + 1}`}
            />
          ))}
        </div>
      </div>

      {group && onDelete ? (
        <button type="button" className={styles.deleteRow} onClick={() => void handleDelete()} disabled={saving}>
          {t('balance', 'customGroupDelete')}
        </button>
      ) : null}
    </FormSheet>
  );
};

export default AccountGroupSheet;
