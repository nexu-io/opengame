import { createHash } from 'node:crypto';

type Entry = {
  id: string;
  title: string;
  kind: string;
  studio: string;
  isVisible: boolean;
  preview: { coverImageUrl: string; previewVideoUrl: string };
  agentSpec: { skillMarkdown: string };
};

type Publication = {
  environment: string;
  resourceId: string;
  channel: string;
  publicationId: string;
  content: Record<string, { items: Entry[] }>;
};

export function readPreview(main: Publication, env: Record<string, string>) {
  const url = new URL(env.OPS_PREVIEW_MAIN);
  if (main.environment !== 'dev' || main.channel !== 'default' ||
      !main.publicationId || main.publicationId !== env.OPS_PREVIEW_PUBLICATION ||
      url.pathname !== '/resources/' + main.resourceId + '/channels/default/main.json') {
    throw new Error('Unexpected preview publication');
  }
  const entries = main.content['zh-CN'].items.filter(item => item.id === 'surprise-unboxing');
  const item = entries[0];
  if (entries.length !== 1 || item.isVisible !== true || item.kind !== 'template' || item.studio !== 'video') {
    throw new Error('Missing or ambiguous video template');
  }
  if (typeof item.title !== 'string' || !item.title.trim() || item.title.length > 120) throw new Error('Invalid title');
  const { coverImageUrl: poster, previewVideoUrl: previewVideo } = item.preview;
  for (const src of [poster, previewVideo]) {
    if (typeof src !== 'string') throw new Error('Invalid preview media');
    const media = new URL(src);
    if (media.origin !== env.OPS_PREVIEW_MEDIA || media.protocol !== 'https:' ||
        src !== media.origin + media.pathname || !/^\/files\/[0-9a-f]{64}$/.test(media.pathname)) {
      throw new Error('Unapproved preview media');
    }
  }
  // Parse only the reviewed recipe. Never pass the full catalog or its Markdown to the client.
  const markdown = item.agentSpec.skillMarkdown;
  if (typeof markdown !== 'string' || createHash('sha256').update(markdown).digest('hex') !== env.OPS_PREVIEW_RECIPE) {
    throw new Error('Review the updated recipe before using it');
  }
  const block = /\x60{3}json\s+([\s\S]*?)\x60{3}/.exec(markdown);
  const recipe = JSON.parse(block?.[1] || 'null');
  const world = recipe?.worlds?.find((entry: { title: string }) => entry.title === '暮色星星派对');
  if (recipe?.name !== item.id || recipe.version !== 3 || !world) throw new Error('Unsupported recipe');
  const shot = recipe.single_take;
  const opening = recipe.opening.replaceAll('{place}', world.place)
    .replaceAll('{truck}', recipe.opening_defaults.truck)
    .replaceAll('{ribbon}', world.ribbon)
    .replaceAll('{landing}', world.landing);
  // The video model controls the duration. The still is a character reference, never frame one.
  const brief = [
    shot.camera.replace('{duration}秒', ''), opening, shot.approach, shot.reveal,
    recipe.cast, world.surprise, world.performance, world.sound, shot.continuity,
  ].join('');
  if (/[{}]|undefined/.test(brief)) throw new Error('Incomplete recipe');
  return { id: item.id, title: item.title, poster, previewVideo, brief };
}
