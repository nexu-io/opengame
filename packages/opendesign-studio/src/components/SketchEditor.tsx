import { useI18n } from '../i18n';
import styles from './cloud/CloudEditor.module.css';

export function SketchEditor() {
  const { t } = useI18n();
  return (
    <p className={styles.notice} role="status">
      {t('fileViewer.sketchUnavailableInCloud')}
    </p>
  );
}
