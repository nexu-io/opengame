import { readFile } from 'node:fs/promises';
import { ToolInputError } from './tool-input-error.ts';

const runtimeKits = ['kits/OneHandInput.js', 'kits/SafeAudioKit.js', 'kits/PlayableShell.js'];

export async function readGameRuntimeKit(referencePath: string): Promise<string> {
  if (!runtimeKits.includes(referencePath)) {
    throw new ToolInputError('Unknown game runtime kit.', 'referencePath', 'invalid_enum');
  }
  return readFile(new URL(`../templates/game-kits/arcade-2d/${referencePath}`, import.meta.url), 'utf8');
}
