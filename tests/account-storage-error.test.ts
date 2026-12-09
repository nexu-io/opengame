import test from 'node:test';
import assert from 'node:assert/strict';
import { accountStorageFailureReason, connectorStorageFailureReason } from '../gateway/account-storage-error.ts';

test('account write failures classify known filesystem codes and use a neutral fallback', () => {
  for (const code of ['EACCES', 'EPERM', 'EROFS']) assert.equal(accountStorageFailureReason({ code }), 'local_storage_permission_denied');
  for (const code of ['EBUSY', 'ETXTBSY', 'EAGAIN']) assert.equal(accountStorageFailureReason({ code }), 'local_storage_file_busy');
  for (const code of ['ENOSPC', 'EDQUOT']) assert.equal(accountStorageFailureReason({ code }), 'local_storage_disk_full');
  for (const code of ['ENOTDIR', 'EISDIR', 'EEXIST', 'ENOENT']) assert.equal(accountStorageFailureReason({ code }), 'local_storage_invalid_path');
  assert.equal(accountStorageFailureReason(new Error('private details')), 'local_storage_unknown');
});

test('connector persistence errors recognize only known OS messages, not raw paths or guessed causes', () => {
  for (const message of ['permission denied', 'Access is denied.', 'read-only file system']) {
    assert.equal(connectorStorageFailureReason('Error: save private fixture: ' + message), 'local_storage_permission_denied');
  }
  for (const message of ['device or resource busy', 'The process cannot access the file because it is being used by another process.']) {
    assert.equal(connectorStorageFailureReason('Error: rename private fixture: ' + message), 'local_storage_file_busy');
  }
  for (const message of ['no space left on device', 'There is not enough space on the disk.']) {
    assert.equal(connectorStorageFailureReason('Error: write private fixture: ' + message), 'local_storage_disk_full');
  }
  assert.equal(connectorStorageFailureReason('Error: mkdir private fixture: not a directory'), 'local_storage_invalid_path');
  assert.equal(connectorStorageFailureReason('Error: rename /permission denied/config.json: private details'), 'local_storage_unknown');
});
