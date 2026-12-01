import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { decodeCocosUuid, inspectCocosGameAssets, stylizeCocosGameAssets } from '../cocos-reskin.ts';
import { dispatchGameTool, GameProjects, gameProjectsFor } from '../game-projects.ts';
import { gameTools } from '../shared/game-tools.ts';
import { validateInput } from '../shared/phase1-tools.ts';

const req = createRequire(import.meta.url);
const sharp = req('sharp');

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

async function snapshotFiles(dir: string) {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return Object.fromEntries(await Promise.all(entries.filter(entry => entry.isFile()).map(async entry => {
    const filename = path.join(entry.parentPath, entry.name);
    return [path.relative(dir, filename), sha256(await readFile(filename))];
  })));
}

/**
 * Create a realistic self-contained Cocos Creator 3.x template bundle on disk
 * (modeled after screw-puzzle: compressed 22-char Base64 UUIDs, white runtime-tinted
 * plate/screw masks, opaque square plate, full-color background, thin bitmap text,
 * cc.AudioClip MP3, prefabs, and SystemJS runtime with //# + git.io URLs).
 */
async function createSyntheticCocos3Template(templatesDir: string, id = 'synthetic-screw-3x') {
  const dir = path.join(templatesDir, id);
  await mkdir(path.join(dir, 'cocos-js'), { recursive: true });
  await mkdir(path.join(dir, 'src'), { recursive: true });
  await mkdir(path.join(dir, 'assets/resources/native/03'), { recursive: true });
  await mkdir(path.join(dir, 'assets/resources/native/0e'), { recursive: true });
  await mkdir(path.join(dir, 'assets/resources/native/1a'), { recursive: true });
  await mkdir(path.join(dir, 'assets/resources/native/2b'), { recursive: true });
  await mkdir(path.join(dir, 'assets/resources/native/3c'), { recursive: true });
  await mkdir(path.join(dir, 'assets/bundle/native/33'), { recursive: true });
  await mkdir(path.join(dir, 'assets/bundle/import/33'), { recursive: true });

  // Verified compressed UUID pairs (matching decodeCocosUuid):
  // 03nPpwv95IIpBRtcpxwzW0 -> 039cfa70-bfde-4822-9051-b5ca71c335b4 (element_yun: white tintable cloud)
  // 0e6HblatlKhb1iHWU5guV7 -> 0ee876e5-6ad9-4a85-bd62-1d653982e57b (bg_1: full-color industrial bg)
  // 1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d (pin: white tintable screw with gray slot)
  // 2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e (element_fang: 100% opaque white square plate)
  // 3c4d5e6f-7a8b-4c9d-8e1f-2a3b4c5d6e7f (start_game: thin bitmap text)
  const yunUuid = '039cfa70-bfde-4822-9051-b5ca71c335b4';
  const bgUuid = '0ee876e5-6ad9-4a85-bd62-1d653982e57b';
  const pinUuid = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
  const fangUuid = '2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e';
  const startUuid = '3c4d5e6f-7a8b-4c9d-8e1f-2a3b4c5d6e7f';
  const audioUuid = '3354212a-80b8-44a4-9099-c8770d2354f0';

  const yunPng = await sharp(Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="140"><circle cx="70" cy="82" r="42" fill="#ffffff"/><circle cx="120" cy="66" r="50" fill="#ffffff"/><circle cx="170" cy="82" r="42" fill="#ffffff"/></svg>',
  )).png().toBuffer();

  const bgPng = await sharp(Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="560"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1e4d6b"/><stop offset="1" stop-color="#2c7a5f"/></linearGradient></defs><rect width="320" height="560" fill="url(#g)"/><rect x="20" y="20" width="280" height="520" fill="none" stroke="#8ad1c2" stroke-width="6"/></svg>',
  )).png().toBuffer();

  const pinPng = await sharp(Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><circle cx="48" cy="48" r="40" fill="#f2f2f2"/><rect x="42" y="22" width="12" height="52" rx="4" fill="#b8b8b8"/><rect x="22" y="42" width="52" height="12" rx="4" fill="#b8b8b8"/></svg>',
  )).png().toBuffer();

  const fangPng = await sharp(Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="180" height="180"><rect width="180" height="180" fill="#ffffff"/></svg>',
  )).png().toBuffer();

  const startPng = await sharp(Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="170" height="70"><text x="85" y="48" text-anchor="middle" font-family="sans-serif" font-size="34" font-weight="700" fill="#ffffff" stroke="#111111" stroke-width="3">PLAY</text></svg>',
  )).png().toBuffer();

  await writeFile(path.join(dir, 'assets/resources/native/03/03nPpwv95IIpBRtcpxwzW0.png'), yunPng);
  await writeFile(path.join(dir, `assets/resources/native/0e/${bgUuid}.png`), bgPng);
  await writeFile(path.join(dir, `assets/resources/native/1a/${pinUuid}.png`), pinPng);
  await writeFile(path.join(dir, `assets/resources/native/2b/${fangUuid}.png`), fangPng);
  await writeFile(path.join(dir, `assets/resources/native/3c/${startUuid}.png`), startPng);
  await writeFile(path.join(dir, `assets/bundle/native/33/${audioUuid}.mp3`), Buffer.from('ID3\x03\x00\x00\x00\x00\x00\x00dummy-mp3'));
  await writeFile(
    path.join(dir, `assets/bundle/import/33/${audioUuid}.json`),
    JSON.stringify([1, 0, 0, [['cc.AudioClip', ['_name', '_native', '_duration'], 0]], [[0, 0, 1, 2, 4]], [[0, 'duang', '.mp3', 0.384], -1], 0, 0, [], [], []]),
  );

  await writeFile(path.join(dir, 'assets/resources/config.json'), JSON.stringify({
    uuids: [
      '03nPpwv95IIpBRtcpxwzW0@6c48a',
      '0e6HblatlKhb1iHWU5guV7@6c48a',
      pinUuid,
      fangUuid,
      startUuid,
    ],
    paths: {
      '0': ['images/element_yun/texture', 3, 1],
      '1': ['images/bg_1/texture', 3, 1],
      '2': ['images/pin/texture', 3, 1],
      '3': ['images/element_fang/texture', 3, 1],
      '4': ['images/start_game/texture', 3, 1],
    },
  }));

  await writeFile(path.join(dir, 'assets/bundle/config.json'), JSON.stringify({
    uuids: [audioUuid, '04LDE1xo1MwLFE7WfkslEx', '04205Td2NDP4i3MaQZfGMO'],
    paths: {
      '0': ['Preload/Clips/duang', 2, 1],
      '1': ['Preload/Prefabs/lvl_1', 1, 1],
      '2': ['Preload/Prefabs/unit_2_1', 1, 1],
    },
  }));

  await writeFile(path.join(dir, 'application.js'), 'export function createApplication() { return { start() {} }; }\n');
  await writeFile(path.join(dir, 'cocos-js/cc.js'), '// cocos engine runtime\n');
  // Include the exact SystemJS sourceMappingURL + git.io error doc string that previously crashed validate()!
  await writeFile(path.join(dir, 'src/system.bundle.js'), 'const doc = "https://git.io/JvFET#3";\n//# sourceMappingURL=system.bundle.js.map\n');
  await writeFile(
    path.join(dir, 'index.html'),
    '<!doctype html><html><head><meta charset="utf-8"><title>Screw 3x</title></head><body><canvas id="GameCanvas"></canvas><script src="src/system.bundle.js"></script></body></html>',
  );
  await writeFile(path.join(dir, 'game.json'), JSON.stringify({
    id,
    title: 'Synthetic Screw 3x',
    description: 'Unbolt colored plates.',
    genre: 'casual',
    style: 'minimal',
    setting: 'modern',
    multiplayer: false,
    maxPlayers: 1,
    orientation: 'portrait',
    status: 'published',
    cover: null,
    plays: 100,
    likes: 0,
    dislikes: 0,
    remixOf: null,
    controls: 'Tap screws to unbolt.',
    createdAt: '2026-11-20T00:00:00.000Z',
    updatedAt: '2026-11-20T00:00:00.000Z',
  }));

  return { dir, yunUuid, bgUuid, pinUuid, fangUuid, startUuid, audioUuid };
}

/** Create a synthetic Cocos 2.x bundle whose config.paths is empty and SpriteFrames live in packed import JSON. */
async function createSyntheticCocos2Bundle(rootDir: string, bundleDir = 'assets/main', nativeFolder = 'native') {
  const nativePath = path.join(bundleDir, nativeFolder, '02');
  await mkdir(path.join(rootDir, nativePath), { recursive: true });
  await mkdir(path.join(rootDir, bundleDir, 'import/06'), { recursive: true });
  await writeFile(path.join(rootDir, 'cocos2d-js-min.js'), '// cocos 2.x runtime\n');
  await writeFile(path.join(rootDir, bundleDir, 'config.json'), JSON.stringify({ uuids: ['02/B1J4CpIn4ooMDaMEX8S'], paths: {} }));

  const texUuid = decodeCocosUuid('02/B1J4CpIn4ooMDaMEX8S');
  const atlasPng = await sharp(Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="64"><circle cx="32" cy="32" r="24" fill="#ff5555"/><rect x="72" y="12" width="40" height="40" rx="8" fill="#55aaff"/></svg>',
  )).png().toBuffer();
  const assetPath = path.join(nativePath, `${texUuid}.png`);
  await writeFile(path.join(rootDir, assetPath), atlasPng);
  await writeFile(
    path.join(rootDir, bundleDir, 'import/06/06384c5da.json'),
    JSON.stringify([
      1,
      ['02/B1J4CpIn4ooMDaMEX8S'],
      ['_textureSetter'],
      ['cc.SpriteFrame'],
      0,
      [
        [[{ name: 'btn_play', rect: [0, 0, 64, 64], originalSize: [64, 64] }], [0], 0, [0], [0], [0]],
        [[{ name: 'btn_retry', rect: [64, 0, 64, 64], originalSize: [64, 64] }], [0], 0, [0], [0], [0]],
      ],
    ]),
  );
  return { assetPath };
}

test('decodeCocosUuid decodes Cocos 3.x (22-char + subasset), 2.x (22/23-char), and 36-char UUIDs', () => {
  assert.equal(
    decodeCocosUuid('03nPpwv95IIpBRtcpxwzW0@6c48a'),
    '039cfa70-bfde-4822-9051-b5ca71c335b4',
  );
  assert.equal(
    decodeCocosUuid('0e6HblatlKhb1iHWU5guV7@6c48a'),
    '0ee876e5-6ad9-4a85-bd62-1d653982e57b',
  );
  assert.equal(
    decodeCocosUuid('039CFA70-BFDE-4822-9051-B5CA71C335B4'),
    '039cfa70-bfde-4822-9051-b5ca71c335b4',
  );
  const decoded23 = decodeCocosUuid('fc991dd70033146a9a65392');
  assert.match(decoded23, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
});

test('inspectCocosGameAssets accurately maps Cocos 3.x tintable masks, backgrounds, text, and audio', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'om-cocos-inspect-3x-'));
  try {
    const { dir } = await createSyntheticCocos3Template(root);
    const result = await inspectCocosGameAssets({
      gameDir: dir,
      generateContactSheet: false,
    });

    assert.equal(result.isCocos, true);
    assert.equal(result.engine, 'cocos-3');
    assert.equal(result.totalImages, 5);
    assert.equal(result.totalAudio, 1);
    assert.equal(result.prefabCount, 2);
    assert.equal(result.tintableCount, 3);

    const byName = (needle: string) => result.assets.find(a => a.semanticName.endsWith(needle));
    const bg1 = byName('images/bg_1');
    const pin = byName('images/pin');
    const yun = byName('images/element_yun');
    const fang = byName('images/element_fang');
    const startGame = byName('images/start_game');
    const duangAudio = byName('/duang');

    assert.ok(bg1);
    assert.equal(bg1.role, 'background');
    assert.equal(bg1.isGrayscaleTintable, false);

    assert.ok(pin);
    assert.equal(pin.isGrayscaleTintable, true);

    assert.ok(yun);
    assert.equal(yun.isGrayscaleTintable, true);
    assert.equal(yun.role, 'shape_mask');

    assert.ok(fang);
    assert.equal(fang.isGrayscaleTintable, true);
    assert.equal(fang.role, 'shape_mask');

    assert.ok(startGame);
    assert.equal(startGame.role, 'logo_or_text');

    assert.ok(duangAudio);
    assert.equal(duangAudio.kind, 'audio');
    assert.equal(duangAudio.format, 'mp3');
    assert.equal(duangAudio.durationSec, 0.384);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('inspectCocosGameAssets recovers packed SpriteFrame atlas names in Cocos 2.x bundles', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'om-cocos-inspect-2x-'));
  try {
    await createSyntheticCocos2Bundle(root);
    const result = await inspectCocosGameAssets({
      gameDir: root,
      generateContactSheet: false,
    });
    assert.equal(result.isCocos, true);
    assert.equal(result.engine, 'cocos-2');
    assert.equal(result.totalImages, 1);
    assert.equal(result.spriteSheetCount, 1);
    const atlas = result.assets[0];
    assert.equal(atlas.isSpriteSheet, true);
    assert.equal(atlas.role, 'sprite_sheet');
    assert.deepEqual(atlas.spriteFrameNames, ['btn_play', 'btn_retry']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('Cocos 2.x raw assets retain atlas metadata and participate in batch styling', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'om-cocos-raw-assets-'));
  try {
    const { assetPath } = await createSyntheticCocos2Bundle(root, 'res', 'raw-assets');
    const inspected = await inspectCocosGameAssets({ gameDir: root, generateContactSheet: false });
    assert.equal(inspected.assets.length, 1);
    assert.equal(inspected.assets[0].path, assetPath.split(path.sep).join('/'));
    assert.equal(inspected.assets[0].isSpriteSheet, true);
    const styled = await stylizeCocosGameAssets({ gameDir: root, stylePreset: 'meme-doodle' });
    assert.equal(styled.totalStylized, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('end-to-end lossless Cocos reskin preserves dimensions, alpha silhouettes, runtime, and passes validate', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'om-cocos-reskin-e2e-'));
  const templatesDir = path.join(root, 'templates');
  const workspace = path.join(root, 'workspace');
  try {
    const { dir: templateDir } = await createSyntheticCocos3Template(templatesDir, 'synthetic-screw-3x');
    const templateBefore = await snapshotFiles(templateDir);
    const service = new GameProjects(workspace, templatesDir);
    const sourceInspection = await service.cocosAssets('synthetic-screw-3x', { action: 'inspect' });
    assert.equal(sourceInspection.contactSheetPath, null);
    const remixed = await service.remix('synthetic-screw-3x');
    const gameId = remixed.game.id;
    assert.equal(remixed.game.reskinnable, false);
    assert.match(remixed.agentInstruction, /openmotion_game_cocos_assets/);

    // Validate MCP schema & read/write annotations
    const tool = gameTools.find(t => t.name === 'openmotion_game_cocos_assets')!;
    assert.ok(tool);
    validateInput(tool.inputSchema, { id: gameId, action: 'inspect' });
    validateInput(tool.inputSchema, { id: gameId, action: 'stylize_batch', stylePreset: 'meme-doodle' });
    assert.equal(tool.annotations.readOnlyHint, false);

    // Snapshot Cocos runtime & prefab hashes before reskin
    const gameDir = (await service.locate(gameId, true)).dir;
    const runtimeHashesBefore = {
      appJs: sha256(await readFile(path.join(gameDir, 'application.js'))),
      indexHtml: sha256(await readFile(path.join(gameDir, 'index.html'))),
      bundleConfig: sha256(await readFile(path.join(gameDir, 'assets/bundle/config.json'))),
    };

    // 1. Inspect + generate contact sheet (via service.cocosAssets directly using our synthetic template dir)
    const inspected = await service.cocosAssets(gameId, { action: 'inspect' }) as any;
    assert.equal(inspected.isCocos, true);
    assert.ok(inspected.contactSheetPath);
    const sheetMeta = await sharp(inspected.contactSheetPath).metadata();
    assert.ok((sheetMeta.width ?? 0) > 400 && (sheetMeta.height ?? 0) > 200);

    const bg1 = inspected.assets.find((a: any) => a.semanticName.endsWith('images/bg_1'));
    const yun = inspected.assets.find((a: any) => a.semanticName.endsWith('images/element_yun'));
    const fang = inspected.assets.find((a: any) => a.semanticName.endsWith('images/element_fang'));
    assert.ok(bg1 && yun && fang);

    const origYunRaw = await sharp(path.join(gameDir, yun.path)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });

    // 2. Seed a workspace Asset Library image to test assetId replacement
    const assetId = randomUUID();
    const versionId = randomUUID();
    const assetPng = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#7ed957"/><circle cx="128" cy="128" r="80" fill="#fff8e7" stroke="#2b2118" stroke-width="10"/></svg>')).png().toBuffer();
    const fileDir = path.join(workspace, 'asset-library', 'files', assetId, versionId);
    const recordsDir = path.join(workspace, 'asset-library', 'records');
    await mkdir(fileDir, { recursive: true });
    await mkdir(recordsDir, { recursive: true });
    await writeFile(path.join(fileDir, 'meadow.png'), assetPng);
    await writeFile(path.join(recordsDir, `${assetId}.json`), JSON.stringify({
      id: assetId,
      name: 'Meadow Doodle',
      modality: 'image',
      currentVersionId: versionId,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      versions: [{
        id: versionId,
        filename: 'meadow.png',
        mimeType: 'image/png',
        bytes: assetPng.length,
        width: 256,
        height: 256,
        source: 'upload',
        createdAt: Date.now(),
      }],
    }));

    // 3. Replace bg_1 with bespoke SVG (also verify assetId replacement works)
    const doodleBgSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${bg1.width} ${bg1.height}">
      <rect width="${bg1.width}" height="${bg1.height}" fill="#8ee35f"/>
      <circle cx="80" cy="110" r="46" fill="#fff8e7" stroke="#2b2118" stroke-width="6"/>
    </svg>`;

    const replacedSvg = await service.cocosAssets(gameId, {
      action: 'replace',
      items: [{ targetPath: bg1.path, svg: doodleBgSvg }],
    }) as any;
    assert.equal(replacedSvg.totalReplaced, 1);
    assert.equal(replacedSvg.replaced[0].width, bg1.width);
    assert.equal(replacedSvg.replaced[0].height, bg1.height);
    assert.equal(replacedSvg.replaced[0].usedPristineReference, true);

    const replacedAsset = await service.cocosAssets(gameId, {
      action: 'replace',
      items: [{ targetPath: bg1.path, assetId }],
    }) as any;
    assert.equal(replacedAsset.totalReplaced, 1);
    const newBgMeta = await sharp(path.join(gameDir, bg1.path)).metadata();
    assert.equal(newBgMeta.width, bg1.width);
    assert.equal(newBgMeta.height, bg1.height);

    // 4. Batch stylize all remaining sprites in meme-doodle style
    const stylized = await service.cocosAssets(gameId, {
      action: 'stylize_batch',
      stylePreset: 'meme-doodle',
      excludePaths: [bg1.path],
    }) as any;
    assert.equal(stylized.totalStylized, 4);

    // Verify element_yun exact dimensions, ZERO alpha drift, bright tintable interior, dark outline!
    const newYunRaw = await sharp(path.join(gameDir, yun.path)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    assert.equal(newYunRaw.info.width, origYunRaw.info.width);
    assert.equal(newYunRaw.info.height, origYunRaw.info.height);

    let alphaDiffs = 0;
    let brightWhiteInteriorPixels = 0;
    let darkOutlinePixels = 0;
    for (let i = 0; i < origYunRaw.data.length; i += 4) {
      if (newYunRaw.data[i + 3] !== origYunRaw.data[i + 3]) alphaDiffs++;
      if (newYunRaw.data[i + 3] >= 200) {
        const lum = 0.299 * newYunRaw.data[i] + 0.587 * newYunRaw.data[i + 1] + 0.114 * newYunRaw.data[i + 2];
        if (lum >= 210) brightWhiteInteriorPixels++;
        if (lum <= 80) darkOutlinePixels++;
      }
    }
    assert.equal(alphaDiffs, 0, 'alpha silhouette must match original Box2D-aligned mask pixel-for-pixel');
    assert.ok(brightWhiteInteriorPixels > 4000, `tintable interior must stay bright neutral white, got ${brightWhiteInteriorPixels}`);
    assert.ok(darkOutlinePixels > 200, `meme-doodle outline must appear along inner silhouette, got ${darkOutlinePixels}`);

    // Verify solid opaque square plate (element_fang) also receives border outline!
    const newFangRaw = await sharp(path.join(gameDir, fang.path)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const cornerLum = 0.299 * newFangRaw.data[0] + 0.587 * newFangRaw.data[1] + 0.114 * newFangRaw.data[2];
    const centerOff = (90 * 180 + 90) * 4;
    const centerLum = 0.299 * newFangRaw.data[centerOff] + 0.587 * newFangRaw.data[centerOff + 1] + 0.114 * newFangRaw.data[centerOff + 2];
    assert.ok(cornerLum <= 80, `solid square plate edge should have dark outline, got lum=${cornerLum}`);
    assert.ok(centerLum >= 220, `solid square plate center should stay bright white, got lum=${centerLum}`);

    // 5. Idempotency: re-stylizing in cyber-neon reads pristine template source cleanly
    const cyber = await service.cocosAssets(gameId, {
      action: 'stylize_batch',
      stylePreset: 'cyber-neon',
      targetPaths: [yun.path],
    }) as any;
    assert.equal(cyber.totalStylized, 1);
    const cyberYunRaw = await sharp(path.join(gameDir, yun.path)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    let cyberAlphaDiffs = 0;
    for (let i = 0; i < origYunRaw.data.length; i += 4) {
      if (cyberYunRaw.data[i + 3] !== origYunRaw.data[i + 3]) cyberAlphaDiffs++;
    }
    assert.equal(cyberAlphaDiffs, 0);

    // 6. Cocos runtime & prefabs are 100% byte-for-byte untouched!
    assert.equal(sha256(await readFile(path.join(gameDir, 'application.js'))), runtimeHashesBefore.appJs);
    assert.equal(sha256(await readFile(path.join(gameDir, 'index.html'))), runtimeHashesBefore.indexHtml);
    assert.equal(sha256(await readFile(path.join(gameDir, 'assets/bundle/config.json'))), runtimeHashesBefore.bundleConfig);

    // 7. openmotion_game_validate passes cleanly on reskinned Cocos game (even with SystemJS //# + git.io)!
    const validation = await service.validate(gameId);
    assert.equal(validation.passed, true, `validate diagnostics: ${JSON.stringify(validation.diagnostics)}`);

    // 8. dispatchGameTool routing & security guards
    const dispatchInspect = await dispatchGameTool('openmotion_game_cocos_assets', { id: gameId, action: 'inspect' }, workspace) as any;
    assert.equal(dispatchInspect.isCocos, true);
    await assert.rejects(
      dispatchGameTool('openmotion_game_cocos_assets', { id: gameId, action: 'replace', items: [{ targetPath: '../escape.png', svg: doodleBgSvg }] }, workspace),
      /Unsafe Cocos asset path/,
    );
    await assert.rejects(
      dispatchGameTool('openmotion_game_cocos_assets', { id: gameId, action: 'replace', items: [{ targetPath: 'assets/internal/default.png', svg: doodleBgSvg }] }, workspace),
      /internal engine asset/,
    );
    await assert.rejects(
      dispatchGameTool('openmotion_game_cocos_assets', { id: gameId, action: 'replace', items: [{ targetPath: 'application.js', svg: doodleBgSvg }] }, workspace),
      /inside assets\//,
    );
    await assert.rejects(
      service.cocosAssets('synthetic-screw-3x', { action: 'stylize_batch', stylePreset: 'meme-doodle' }),
      /Game not found/,
    );
    assert.deepEqual(await snapshotFiles(templateDir), templateBefore, 'Reskin must leave every source template file unchanged');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
