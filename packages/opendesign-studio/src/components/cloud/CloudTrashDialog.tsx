import { useEffect, useId, useRef, useState } from 'react';
import { Button } from 'open-design-ui-tabs/button';
import actions from '../../collab/CloudActions.module.css';
import { useI18n } from '../../i18n';
import messages from '../../i18n/trash.json';
import { useWorkbenchTheme } from '../../platform/hosted-runtime';
import { DesignCloudApiError, type DesignCloudClient, type TrashedDesignProject } from '../../providers/design-cloud-client';
import { Dialog, DialogTitle } from '../../shims/components';

export function trashCopy(locale: string) {
  return (messages as Record<string, typeof messages.en>)[locale] ?? messages.en;
}

export function CloudTrashDialog({ client, onChanged, onClose }: {
  client: Pick<DesignCloudClient, 'listTrashedProjects' | 'restoreTrashedProject' | 'permanentlyDeleteProject'>;
  onChanged: () => void;
  onClose: () => void;
}) {
  const { locale, t } = useI18n();
  const copy = trashCopy(locale);
  const theme = useWorkbenchTheme();
  const title = useId();
  const generation = useRef(0);
  const request = useRef<AbortController | null>(null);
  const [rows, setRows] = useState<TrashedDesignProject[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    const gen = ++generation.current;
    const current = () => !controller.signal.aborted && gen === generation.current;
    request.current = controller;
    setRows([]);
    setBusy(true);
    setError('');
    void client.listTrashedProjects(controller.signal).then(list => {
      if (current()) setRows(list);
    }, cause => {
      if (current()) setError(String(cause));
    }).finally(() => {
      if (current()) setBusy(false);
    });
    return () => controller.abort();
  }, [client]);

  async function change(row: TrashedDesignProject, remove: boolean) {
    const controller = request.current;
    if (busy || !controller || controller.signal.aborted) return;
    const gen = generation.current;
    const current = () => !controller.signal.aborted && gen === generation.current;
    setBusy(true);
    setError('');
    try {
      const action = remove ? client.permanentlyDeleteProject : client.restoreTrashedProject;
      await action(row.projectId, row.deletedAt, controller.signal);
      if (!current()) return;
      setRows(list => list.filter(item => item.projectId !== row.projectId));
      onChanged();
    } catch (cause) {
      if (!current()) return;
      setError(cause instanceof Error ? cause.message : String(cause));
      if (cause instanceof DesignCloudApiError && cause.status === 409) {
        setRows([]);
        try {
          const list = await client.listTrashedProjects(controller.signal);
          if (current()) setRows(list);
        } catch (refreshError) {
          if (current()) setError(cause.message + ' ' + String(refreshError));
        }
      }
    } finally {
      if (current()) setBusy(false);
    }
  }

  function close() {
    request.current?.abort();
    onClose();
  }

  return (
    <Dialog className={actions.dialog} ariaLabelledBy={title} onClose={close}>
      <div data-theme={theme}>
        <DialogTitle id={title}>{copy.title}</DialogTitle>
        {error && <p role="alert">{error}</p>}
        {busy && <p role="status">{t('common.loading')}</p>}
        {!busy && !error && !rows.length && <p>{copy.empty}</p>}
        {rows.map(row => (
          <article key={row.projectId}>
            <strong>{row.title}</strong>
            {row.canManageProject && <div>
              <Button size="sm" disabled={busy} aria-label={copy.restoreLabel.replace('{title}', () => row.title)}
                onClick={() => void change(row, false)}>{copy.restore}</Button>
              <Button size="sm" variant="ghost" disabled={busy} aria-label={copy.removeLabel.replace('{title}', () => row.title)}
                onClick={() => void change(row, true)}>{copy.remove}</Button>
            </div>}
          </article>
        ))}
        <Button size="sm" variant="ghost" onClick={close}>{t('common.close')}</Button>
      </div>
    </Dialog>
  );
}
