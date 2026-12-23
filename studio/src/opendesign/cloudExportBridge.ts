import type { CloudBrowserExportOptions } from '../../../packages/opendesign-studio/src/runtime/cloud-export';

export type CloudDesignPrintExportOptions = Pick<
  CloudBrowserExportOptions,
  'client' | 'projectId' | 'filePath' | 'fallbackTitle' | 'versionId'
> & {
  targetWindow?: Window | null;
};

export async function detectCloudDesignDeckHtml(html: string): Promise<boolean> {
  const { sourceLooksLikeExportableDeck } = await import(
    '../../../packages/opendesign-studio/src/runtime/speaker-notes'
  );
  return sourceLooksLikeExportableDeck(html);
}

export async function exportCloudDesignAsBrowserPdf(opts: CloudBrowserExportOptions): Promise<string> {
  const { exportProjectAsBrowserPdf } = await import(
    '../../../packages/opendesign-studio/src/runtime/cloud-export'
  );
  return exportProjectAsBrowserPdf(opts);
}

export async function exportCloudDesignAsBrowserPptx(opts: CloudBrowserExportOptions): Promise<string> {
  const { exportProjectAsBrowserPptx } = await import(
    '../../../packages/opendesign-studio/src/runtime/cloud-export'
  );
  return exportProjectAsBrowserPptx(opts);
}

export async function exportCloudDesignAsPrintPdf(
  opts: CloudDesignPrintExportOptions,
): Promise<{ ok: true } | { ok: false; reason: 'popup-blocked' }> {
  const { exportProjectAsPrintPdf } = await import(
    '../../../packages/opendesign-studio/src/runtime/cloud-export'
  );
  return exportProjectAsPrintPdf(opts);
}
