import type { AccountStorageFailureReason } from '../shared/provider-directory.ts';

/** Classify only at a local write boundary; never expose raw paths or connector stderr. */
export function accountStorageFailureReason(error: unknown): AccountStorageFailureReason {
  switch ((error as NodeJS.ErrnoException | undefined)?.code) {
    case 'EACCES': case 'EPERM': case 'EROFS': return 'local_storage_permission_denied';
    case 'EBUSY': case 'ETXTBSY': case 'EAGAIN': return 'local_storage_file_busy';
    case 'ENOSPC': case 'EDQUOT': return 'local_storage_disk_full';
    case 'ENOTDIR': case 'EISDIR': case 'EEXIST': case 'ENOENT': case 'ENAMETOOLONG': case 'ELOOP': return 'local_storage_invalid_path';
    default: return 'local_storage_unknown';
  }
}

/** Called only after a connector credential_persist_error stage. Go wraps OS errors after a colon. */
export function connectorStorageFailureReason(stderr: string): AccountStorageFailureReason {
  if (/(?:^|:\s+)(?:device or resource busy|resource temporarily unavailable|text file busy|the process cannot access the file because it is being used by another process|the process cannot access the file because another process has locked a portion of the file|sharing violation)\.?\s*$/im.test(stderr)) return 'local_storage_file_busy';
  if (/(?:^|:\s+)(?:permission denied|operation not permitted|read-only file system|access is denied)\.?\s*$/im.test(stderr)) return 'local_storage_permission_denied';
  if (/(?:^|:\s+)(?:no space left on device|disk quota exceeded|there is not enough space on the disk|the disk is full)\.?\s*$/im.test(stderr)) return 'local_storage_disk_full';
  if (/(?:^|:\s+)(?:not a directory|is a directory|file exists|no such file or directory|the system cannot find the path specified)\.?\s*$/im.test(stderr)) return 'local_storage_invalid_path';
  return 'local_storage_unknown';
}

export const accountStorageFailureMessages: Record<AccountStorageFailureReason, string> = {
  local_storage_permission_denied: "Couldn't save your sign-in locally. Check that your OpenDesign account folder is writable, then retry.",
  local_storage_file_busy: "Couldn't save your sign-in locally because a file is in use. Close any other app using the account files, then retry.",
  local_storage_disk_full: "Couldn't save your sign-in locally because storage is full or the disk quota was exceeded. Free up space, then retry.",
  local_storage_invalid_path: "Couldn't save your sign-in locally because the account path is unavailable or invalid. Check the OpenDesign account folder, then retry.",
  local_storage_unknown: "Couldn't save your sign-in locally. Check the OpenDesign account folder, its permissions and available disk space, then retry.",
};
