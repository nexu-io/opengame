import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { commerceSchedule, isTemplateExample } from '../../shared/drama-ad-template.ts';
import { isDramaVoiceOnly } from '../../shared/drama-ad-timeline.ts';
import type { WorkflowAppDramaPlan } from '../../shared/workflow-apps.ts';
import { dialogueFromBeatLines, loadDramaAdDirectorSkill } from './workflow-app-drama-director.ts';
import { buildSrtFromBeats, type WorkflowAppLlmPlanInput } from './workflow-app-runner-helpers.ts';

const director = fileURLToPath(new URL('./commerce-dialogue/bridge.py', import.meta.url));
type Schedule = NonNullable<ReturnType<typeof commerceSchedule>>;
interface DirectedPlan {
  title: string;
  cast: string;
  continuity: string;
  keywords: string[];
  scenes: { name: string; camera: string; duration: number; lines: { text: string; start: number }[] }[];
  videos: { prompt: string; ratio: string; duration: number }[];
}

// Only a packaged local script receives untrusted text, always on stdin.
// No uploaded code, shell, API keys, identity tokens or media paths cross this boundary.
async function invoke<T>(data: object): Promise<T> {
  const input = JSON.stringify(data);
  if (Buffer.byteLength(input) > 1024 * 1024) throw new Error('Director input is too large.');
  return new Promise<T>((resolve, reject) => {
    const job = execFile('python3', ['-I', '-B', '-X', 'utf8', director], {
      env: {}, timeout: 15_000, maxBuffer: 2 * 1024 * 1024,
    }, (error, output) => {
      if (error) return reject(new Error('Could not run the commerce-dialogue director.', { cause: error }));
      try {
        const result = JSON.parse(output);
        if (result.error) return reject(new Error(result.error));
        resolve(result);
      } catch {
        reject(new Error('Invalid commerce-dialogue response.'));
      }
    });
    job.stdin?.on('error', reject);
    job.stdin?.end(input);
  });
}

function toPlan({ timeline, templateId }: Schedule, plan: DirectedPlan, modelUsed?: string): WorkflowAppDramaPlan {
  if (plan.scenes.length !== timeline.shots.length || plan.videos.length !== plan.scenes.length) {
    throw new Error('Director scene count changed. Review the script before generating.');
  }
  const beats = plan.scenes.map((scene, i) => {
    const { durationSec, lines } = timeline.shots[i];
    const video = plan.videos[i];
    if (scene.duration !== durationSec || video.duration !== durationSec || video.ratio !== '9:16' ||
        lines.length !== scene.lines.length || lines.some((line, j) =>
          line.text !== scene.lines[j].text || line.startSec !== scene.lines[j].start)) {
      throw new Error('Director timing differs from the preview. Review the script before generating.');
    }
    return {
      index: i + 1, durationSec, camera: scene.camera, action: scene.name, lines,
      dialogue: dialogueFromBeatLines(lines), visualPrompt: video.prompt,
    };
  });
  return {
    templateId, title: plan.title, visualStyle: plan.videos[0].prompt.split('。')[0],
    turnaroundPrompt: plan.cast, continuityNote: plan.continuity, lockedKeywords: plan.keywords,
    sourceTimeline: true, timingVersion: 2, timingMode: timeline.timingMode, modelUsed,
    characters: timeline.roles.map(name => ({ name, appearance: '', wardrobe: '' })),
    beats, srt: buildSrtFromBeats(beats, plan.keywords),
  };
}

export async function authoredDramaPlan(script: string, note?: string): Promise<WorkflowAppDramaPlan | undefined> {
  if (!isTemplateExample(script, note)) return undefined;
  const schedule = commerceSchedule(script)!;
  return toPlan(schedule, await invoke<DirectedPlan>({ script, example: true }));
}

/** Keep AMR Pilot as the only planner transport. The template owns both sides of the JSON contract. */
export async function commercePlanner(input: WorkflowAppLlmPlanInput) {
  const schedule = input.commerce;
  if (!schedule || schedule.templateId === 'commerce-dialogue/yam-v1') return undefined;
  const locked = schedule.templateId === 'commerce-dialogue/locked' ? schedule.timeline.shots.map(shot => ({
    duration: shot.durationSec,
    lines: shot.lines.map(line => ({
      actor: line.speaker, offscreen: Boolean(line.offscreen), text: line.text, start: line.startSec,
      speaker: line.offscreen && !isDramaVoiceOnly(line.speaker) ? loadDramaAdDirectorSkill().meta.zh.offscreenPrefix + line.speaker : line.speaker,
    })),
  })) : undefined;
  const source = { script: input.script, direction: input.adaptationNote, locked };
  const request = await invoke<{ model: string; instructions: string; text: string }>(source);
  return {
    ...request,
    async complete(answer: Record<string, unknown>, model: string) {
      const plan = await invoke<DirectedPlan>({ ...source, answer });
      return toPlan(schedule, plan, model);
    },
  };
}
