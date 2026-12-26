import { Text, View } from 'nsh';

import { useLocalization, useThemedStyles } from '../../../../ui/refHostAdapter';

import { createStyles } from './styles';

export function PendingBackupBadge() {
  const { t } = useLocalization();
  const styles = useThemedStyles(createStyles);
  return (
    <View style={[styles.hiddenBadge, styles.backupBadge]}>
      <View style={styles.backupDot} />
      <Text style={styles.hiddenBadgeText}>{t('accounts.backup.pendingBadge')}</Text>
    </View>
  );
}
