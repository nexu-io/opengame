import type { Locale } from '../../i18n/types';

export interface CloudTrashCopy {
  tabLabel: string;
  searchPlaceholder: string;
  empty: string;
  deletedPrefix: string;
  restore: string;
  restoring: string;
  deletePermanently: string;
  deleting: string;
  confirmDeleteTitle: string;
  confirmDeleteDescription: string;
  restoreHint: string;
  conflictNotice: string;
  loadFailed: string;
  actionFailed: string;
  readOnlyHint: string;
}

const en: CloudTrashCopy = {
  tabLabel: 'Trash',
  searchPlaceholder: 'Search trash…',
  empty: 'Trash is empty.',
  deletedPrefix: 'Deleted',
  restore: 'Restore',
  restoring: 'Restoring…',
  deletePermanently: 'Delete permanently',
  deleting: 'Deleting…',
  confirmDeleteTitle: 'Delete project permanently?',
  confirmDeleteDescription: 'This permanently deletes the project and its version history. This action cannot be undone.',
  restoreHint: 'Restored projects keep their version history; previous public share links stay revoked.',
  conflictNotice: 'This trash item changed. The trash list has been refreshed.',
  loadFailed: 'Could not load trash. Please try again.',
  actionFailed: 'Action failed. Please try again.',
  readOnlyHint: 'This workspace is read-only.',
};

const zhCN: CloudTrashCopy = {
  tabLabel: '回收站',
  searchPlaceholder: '搜索回收站项目…',
  empty: '回收站为空。',
  deletedPrefix: '删除于',
  restore: '恢复',
  restoring: '恢复中…',
  deletePermanently: '彻底删除',
  deleting: '删除中…',
  confirmDeleteTitle: '彻底删除项目？',
  confirmDeleteDescription: '将永久删除该项目及其历史版本，且无法撤销。',
  restoreHint: '恢复后保留历史版本，原公开分享链接不会重新生效。',
  conflictNotice: '回收站记录已变化，已自动刷新列表。',
  loadFailed: '无法加载回收站，请重试。',
  actionFailed: '操作失败，请重试。',
  readOnlyHint: '当前工作空间为只读，无法执行此操作。',
};

const zhTW: CloudTrashCopy = {
  tabLabel: '資源回收桶',
  searchPlaceholder: '搜尋資源回收桶專案…',
  empty: '資源回收桶為空。',
  deletedPrefix: '刪除於',
  restore: '還原',
  restoring: '還原中…',
  deletePermanently: '永久刪除',
  deleting: '刪除中…',
  confirmDeleteTitle: '永久刪除專案？',
  confirmDeleteDescription: '將永久刪除該專案及其歷史版本，且無法復原。',
  restoreHint: '還原後保留歷史版本，原公開分享連結不會重新生效。',
  conflictNotice: '資源回收桶項目已變更，已自動重新整理列表。',
  loadFailed: '無法載入資源回收桶，請重試。',
  actionFailed: '操作失敗，請重試。',
  readOnlyHint: '目前工作空間為唯讀，無法執行此操作。',
};

const copyByLocale: Partial<Record<Locale, CloudTrashCopy>> = {
  en,
  'zh-CN': zhCN,
  'zh-TW': zhTW,
};

export function trashCopy(locale: Locale): CloudTrashCopy {
  return copyByLocale[locale] ?? en;
}

/**
 * Format a PostgreSQL `CAST(deleted_at AS TEXT)` timestamp for display without mutating
 * the raw microsecond string sent back to `/restore` or `/delete`.
 */
export function formatTrashTimestamp(raw: string, locale: Locale): string {
  let normalized = raw.trim().replace(' ', 'T');
  if (normalized.includes('T')) {
    // PostgreSQL CAST(timestamptz AS TEXT) emits offset forms like `+00`, `+08`, or `-0530`.
    // ECMAScript Date requires `Z` or `±HH:MM`, so expand those offsets before parsing.
    normalized = normalized
      .replace(/([+-]\d{2})$/, '$1:00')
      .replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
  }
  const parsed = new Date(normalized);
  if (Number.isNaN(parsed.getTime())) return raw;
  return parsed.toLocaleString(locale, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}
