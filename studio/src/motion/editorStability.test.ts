// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { setCachedCloudDisklessMode } from '../utils/cloudRuntime';
import {
  classifyEditorSaveErrorCode,
  extractEditorSaveStatusCode,
  markEditorSaveFailureReported,
  reportEditorSaveFailed,
  wasEditorSaveFailureReported,
} from './editorStability';
import * as tracertClient from './tracertClient';

describe('editorStability telemetry (OPEND-8241)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    setCachedCloudDisklessMode(null);
  });

  it('splits ordinary editor_save_failed Lens events from confirmed editor_draft_lost P0 signals', () => {
    setCachedCloudDisklessMode(true);
    const captureSpy = vi.spyOn(tracertClient, 'captureTracertEvent').mockImplementation(() => {});
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));

    // Ordinary save failure -> Lens event only, never increments single-event P0 counter.
    reportEditorSaveFailed({
      studio: 'motion',
      saveMode: 'autosave',
      statusCode: 503,
      unsavedChangesLost: false,
    });
    expect(captureSpy).toHaveBeenLastCalledWith(
      'editor_save_failed',
      {
        studio: 'motion',
        save_mode: 'autosave',
        error_code: 'SERVER_ERROR',
        status_code: 503,
        unsaved_changes_lost: false,
        stability_module: 'work_load',
      },
      expect.any(Object),
    );
    expect(fetchSpy).not.toHaveBeenCalled();

    // Confirmed lost draft -> Lens event with unsaved_changes_lost=true AND P0 stability beacon.
    reportEditorSaveFailed({
      studio: 'design',
      saveMode: 'manual',
      statusCode: 409,
      errorCode: 'CONFLICT',
      unsavedChangesLost: true,
    });
    expect(captureSpy).toHaveBeenLastCalledWith(
      'editor_save_failed',
      {
        studio: 'design',
        save_mode: 'manual',
        error_code: 'CONFLICT',
        status_code: 409,
        unsaved_changes_lost: true,
        stability_module: 'work_load',
      },
      expect.any(Object),
    );
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenLastCalledWith(
      '/cloud-api/tracking/stability-signal',
      expect.objectContaining({
        method: 'POST',
        credentials: 'omit',
        keepalive: true,
        body: JSON.stringify({ signal: 'editor_draft_lost' }),
      }),
    );
  });

  it('deduplicates reported errors and extracts nested status codes safely', () => {
    const rootCause = Object.assign(new Error('upstream down'), { status: 503 });
    const wrapped = new Error('save failed', { cause: rootCause });
    expect(extractEditorSaveStatusCode(wrapped)).toBe(503);
    expect(classifyEditorSaveErrorCode(503, 'NOT_ALLOWLISTED', wrapped)).toBe('SERVER_ERROR');
    expect(wasEditorSaveFailureReported(wrapped)).toBe(false);
    markEditorSaveFailureReported(wrapped);
    expect(wasEditorSaveFailureReported(wrapped)).toBe(true);
  });
});
