import type { DesignProjectCapabilities } from '../providers/design-cloud-client';

export type CloudExportFormat = 'html' | 'zip' | 'pdf' | 'print-pdf' | 'pptx';

export interface CloudExportItem {
  format: CloudExportFormat;
  visible: boolean;
  enabled: boolean;
  disabledReason?: 'deck-only' | 'html-only' | 'forbidden';
}

export function cloudExportMenuItems(
  capabilities: Pick<DesignProjectCapabilities, 'canExport'>,
  opts: { isHtml?: boolean; isMarkdown?: boolean; isDeck?: boolean } = {},
): CloudExportItem[] {
  const canExport = capabilities.canExport;
  const isHtml = opts.isHtml ?? true;
  const isMarkdown = opts.isMarkdown ?? false;
  const isDeck = opts.isDeck ?? false;
  const canRenderPdf = isHtml || isMarkdown;
  return [
    { format: 'html', visible: true, enabled: canExport, disabledReason: canExport ? undefined : 'forbidden' },
    { format: 'zip', visible: true, enabled: canExport, disabledReason: canExport ? undefined : 'forbidden' },
    {
      format: 'pdf',
      visible: true,
      enabled: canExport && canRenderPdf,
      disabledReason: !canExport ? 'forbidden' : !canRenderPdf ? 'html-only' : undefined,
    },
    {
      format: 'print-pdf',
      visible: canRenderPdf,
      enabled: canExport && canRenderPdf,
      disabledReason: !canExport ? 'forbidden' : !canRenderPdf ? 'html-only' : undefined,
    },
    {
      format: 'pptx',
      visible: true,
      enabled: canExport && isHtml && isDeck,
      disabledReason: !canExport ? 'forbidden' : !(isHtml && isDeck) ? 'deck-only' : undefined,
    },
  ];
}
