import styles from './cloud/CloudEditor.module.css';

export function SketchEditor() {
  return (
    <p className={styles.notice} role="status">
      Interactive Excalidraw preview is unavailable in Cloud. Open Code to inspect the JSON or export the project.
    </p>
  );
}
