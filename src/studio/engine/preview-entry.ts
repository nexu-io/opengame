import { extractStandaloneEntryFromIndex, isTemplateEntry } from '@hyperframes/core/compiler';
import { virtualDirname, type VirtualProjectReader } from '../virtual-project-store.ts';
import { checkCompositionDepth } from './composition-error.ts';

// A standalone template can inherit the entry shell. Check each source before
// compiling it and resolve paths relative to the document that supplies the shell.
export function readPreviewEntry(project: VirtualProjectReader, entryFile: string, logEntry?: 'preview') {
  const rawEntry = checkCompositionDepth(project, [entryFile], logEntry);
  if (rawEntry === null) return null;
  if (entryFile !== 'index.html' && isTemplateEntry(rawEntry)) {
    const indexHtml = checkCompositionDepth(project, ['index.html'], logEntry);
    const shell = indexHtml === null ? null : extractStandaloneEntryFromIndex(indexHtml, entryFile, rawEntry);
    if (shell) {
      return { entryHtml: shell, sourceDir: '', rootSource: shell === rawEntry ? entryFile : 'index.html' };
    }
  }
  return { entryHtml: rawEntry, sourceDir: virtualDirname(entryFile), rootSource: entryFile };
}
