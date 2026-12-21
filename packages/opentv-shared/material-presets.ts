import type { MaterialCategory, MaterialPreset } from './types.ts';

export const MATERIAL_CATEGORY_TABS: Array<{
  id: MaterialCategory;
  label: string;
  labelEn: string;
}> = [
  { id: 'character', label: '角色', labelEn: 'Characters' },
  { id: 'style', label: '风格', labelEn: 'Styles' },
  { id: 'palette', label: '配色', labelEn: 'Palettes' },
  { id: 'composition', label: '构图', labelEn: 'Composition' },
  { id: 'rhythm', label: '节奏', labelEn: 'Rhythm' },
  { id: 'camera', label: '相机', labelEn: 'Camera' },
];

export const OFFICIAL_MATERIAL_PRESETS: MaterialPreset[] = [
  // ======================== 角色 (Character) ========================
  {
    id: 'char-linye-detective',
    category: 'character',
    name: '林夜 · 赛博雨夜侦探',
    nameEn: 'Lin Ye · Neon Detective',
    description: '黑风衣、湿发、冷峻眼神，右眉骨微疤，适合都市悬疑/赛博短剧男主。',
    promptSnippet:
      'Chinese young man in his late 20s, sharp jawline, subtle scar above right eyebrow, damp black hair, dark tailored trench coat with glowing cyan collar trim, brooding expression',
    tags: ['短剧男主', '赛博', '悬疑'],
    source: 'official',
    aspectHint: '9:16',
    characterSheet: {
      appearance: '27岁东亚男性，轮廓锋利，湿润黑发，右眉骨细疤',
      wardrobe: '深黑色长风衣，内搭炭灰高领针织，领口微带冷蓝光条',
      voiceStyle: '低沉克制男声，语速偏慢带磁性',
    },
  },
  {
    id: 'char-suwan-hacker',
    category: 'character',
    name: '苏晚 · 霓虹黑客少女',
    nameEn: 'Su Wan · Neon Hacker',
    description: '银灰短发、机能风透明雨衣、冷静敏锐，适合都市/科幻漫剧女主。',
    promptSnippet:
      'East Asian young woman, sleek silver-ash bob hair, translucent techwear rain jacket over black crop top, luminous holographic visor glasses, calm determined gaze',
    tags: ['漫剧女主', '机能风', '科幻'],
    source: 'official',
    aspectHint: '9:16',
    characterSheet: {
      appearance: '22岁东亚女性，银灰齐耳短发，目光锐利清冷',
      wardrobe: '半透明机能防雨外套，黑色战术内搭，全息目镜',
      voiceStyle: '清冽知性女声，节奏干脆',
    },
  },
  {
    id: 'char-shenqing-sword',
    category: 'character',
    name: '沈清 · 赛博长安剑客',
    nameEn: 'Shen Qing · Cyber ChangAn Swordsman',
    description: '玄墨刺绣唐装、机械义臂、青铜光纹佩剑，国风赛博漫剧核心角色。',
    promptSnippet:
      'Chinese martial hero in dark ink embroidered Tang-style robe with subtle gold circuit patterns, sleek obsidian cybernetic left forearm, holding a bronze-glowing jian sword',
    tags: ['国风赛博', '漫剧', '武侠'],
    source: 'official',
    aspectHint: '9:16',
    characterSheet: {
      appearance: '青年剑客，束高马尾，眉目英挺',
      wardrobe: '玄黑金纹唐制武服，左小臂精密墨金机械义体',
      voiceStyle: '沉稳侠气青年音',
    },
  },
  {
    id: 'char-ceo-ceo',
    category: 'character',
    name: '顾沉 · 都市高冷总裁',
    nameEn: 'Gu Chen · Urban Drama Lead',
    description: '深灰高定西装、金丝眼镜、压迫感十足，适合都市情感反转短剧。',
    promptSnippet:
      'Handsome East Asian man in early 30s, tailored charcoal three-piece suit, thin gold-rimmed glasses, sleek swept-back dark hair, composed commanding aura',
    tags: ['都市情感', '反转短剧', '现代'],
    source: 'official',
    aspectHint: '9:16',
    characterSheet: {
      appearance: '30岁都市男性，背头，金丝细框眼镜',
      wardrobe: '深炭灰定制西装，深酒红真丝领带',
      voiceStyle: '磁性沉稳低音',
    },
  },

  // ======================== 风格 (Style) ========================
  {
    id: 'style-cinematic-neon',
    category: 'style',
    name: '王家卫霓虹电影感',
    nameEn: 'Cinematic Neon Noir',
    description: '潮湿反光柏油路、35mm胶片颗粒、迷离散景霓虹、强烈情感张力。',
    promptSnippet:
      'cinematic live-action film still, 35mm anamorphic lens, wet asphalt reflections, atmospheric rain mist, subtle film grain, dramatic chiaroscuro lighting',
    tags: ['真人短剧', '电影感', '夜景'],
    source: 'official',
  },
  {
    id: 'style-guofeng-cyber-comic',
    category: 'style',
    name: '国风赛博漫剧',
    nameEn: 'Cyber Guofeng Motion Comic',
    description: '锐利工笔线条、玄幻建筑霓虹灯笼、厚涂赛博光影、高辨识漫剧画风。',
    promptSnippet:
      'high-detail Chinese donghua / motion comic illustration, crisp ink linework, Tang dynasty architecture fused with glowing holographic lanterns, dramatic rim light, ultra detailed',
    tags: ['漫剧', '国风', '赛博'],
    source: 'official',
  },
  {
    id: 'style-urban-glossy',
    category: 'style',
    name: '高定都市爽剧质感',
    nameEn: 'Glossy Urban Drama',
    description: '通透皮肤质感、落地窗都市天际线、高级柔光，适合竖屏热播短剧。',
    promptSnippet:
      'high-end modern urban TV drama photography, clean studio softbox key light, luxury penthouse glass backdrop, crisp focus, natural skin texture',
    tags: ['都市短剧', '写实', '竖屏'],
    source: 'official',
  },
  {
    id: 'style-korean-webtoon',
    category: 'style',
    name: '精品条漫厚涂',
    nameEn: 'Premium Webtoon Paint',
    description: '细腻赛璐璐混合厚涂，强高光眼眸与发丝表现，适合恋爱/奇幻漫剧。',
    promptSnippet:
      'premium Korean/Chinese webtoon key art, luminous cel-shaded painterly finish, expressive eyes, flowing hair strands, dramatic bloom highlights',
    tags: ['漫剧', '二次元', '唯美'],
    source: 'official',
  },

  // ======================== 配色 (Palette) ========================
  {
    id: 'palette-teal-amber',
    category: 'palette',
    name: '青橙霓虹冷暖撞色',
    nameEn: 'Teal & Amber Neon',
    description: '冷青蓝雨夜基调搭配琥珀暖橙霓虹点缀，极具戏剧冲突。',
    promptSnippet:
      'color palette of deep midnight teal, electric cyan, and warm amber-orange neon accents, high cinematic contrast',
    tags: ['冷暖撞色', '悬疑', '赛博'],
    source: 'official',
    swatchColors: ['#0b1d26', '#16c2d5', '#ff8c38', '#ffd29d'],
  },
  {
    id: 'palette-ink-crimson-gold',
    category: 'palette',
    name: '玄墨赤金',
    nameEn: 'Obsidian Crimson & Gold',
    description: '玄墨黑底衬朱砂红与流金纹路，国风史诗与赛博长安首选配色。',
    promptSnippet:
      'color palette of obsidian ink black, vermilion crimson, and burnished antique gold highlights, rich ceremonial atmosphere',
    tags: ['国风', '漫剧', '史诗'],
    source: 'official',
    swatchColors: ['#111015', '#b8292f', '#e0a94f', '#f4dec2'],
  },
  {
    id: 'palette-champagne-slate',
    category: 'palette',
    name: '香槟冷灰高级感',
    nameEn: 'Champagne & Slate',
    description: '低饱和高级灰与暖香槟金高光，适合都市商战与情感短剧。',
    promptSnippet:
      'sophisticated muted slate gray and warm champagne gold color grading, clean editorial look',
    tags: ['都市', '高级感', '写实'],
    source: 'official',
    swatchColors: ['#1e2229', '#4a5260', '#c7b299', '#f2e8dc'],
  },
  {
    id: 'palette-violet-magenta',
    category: 'palette',
    name: '电光紫夜',
    nameEn: 'Electric Violet Dusk',
    description: '深紫与洋红霓虹营造梦幻悬疑或末世浪漫氛围。',
    promptSnippet:
      'vivid deep violet, ultraviolet mist, and magenta neon edge lighting, dreamy nocturnal palette',
    tags: ['夜景', '幻想', '霓虹'],
    source: 'official',
    swatchColors: ['#160f29', '#5a2ca0', '#e040fb', '#98e2ff'],
  },

  // ======================== 构图 (Composition) ========================
  {
    id: 'comp-vertical-rule-thirds',
    category: 'composition',
    name: '9:16 竖屏三分构图',
    nameEn: '9:16 Vertical Rule of Thirds',
    description: '人物居上三分之一视觉焦点，底部预留字幕安全区，短剧黄金构图。',
    promptSnippet:
      'vertical 9:16 framing, subject positioned in upper-third rule-of-thirds intersection, clean headroom, lower quarter uncluttered for dialogue subtitles',
    tags: ['竖屏短剧', '字幕安全区'],
    source: 'official',
    aspectHint: '9:16',
  },
  {
    id: 'comp-ots-confrontation',
    category: 'composition',
    name: '过肩对峙镜头',
    nameEn: 'Over-the-Shoulder Confrontation',
    description: '前景虚化肩膀引入对话压迫感，聚焦对手微表情反转。',
    promptSnippet:
      'over-the-shoulder two-shot composition, blurred foreground silhouette framing the speaker in sharp focus, intense dramatic tension',
    tags: ['对话', '冲突', '反转'],
    source: 'official',
  },
  {
    id: 'comp-dutch-suspense',
    category: 'composition',
    name: '荷兰角斜构图',
    nameEn: 'Dutch Angle Suspense',
    description: '12度倾斜地平线制造危机感、失衡感与心理压迫。',
    promptSnippet:
      'subtle 12-degree Dutch tilt composition, diagonal leading lines, psychological tension and urgency',
    tags: ['悬疑', '高潮', '危机'],
    source: 'official',
  },
  {
    id: 'comp-low-angle-hero',
    category: 'composition',
    name: '低机位仰拍气场',
    nameEn: 'Low-Angle Heroic Frame',
    description: '低角度仰视放大人物气场与高耸建筑纵深，适合打脸/觉醒名场面。',
    promptSnippet:
      'dramatic low-angle upward framing, towering architectural background converging overhead, heroic dominant presence',
    tags: ['爽剧名场面', '气场', '动作'],
    source: 'official',
  },

  // ======================== 节奏 (Rhythm) ========================
  {
    id: 'rhythm-hook-3s',
    category: 'rhythm',
    name: '3秒黄金钩子快剪',
    nameEn: '3s Viral Hook Pacing',
    description: '强动作起手+瞬间定格眼神特写，前3秒锁定完播率。',
    promptSnippet:
      'snappy kinetic motion, sudden dramatic eye-contact pause at climax, high-retention 3-second short-drama hook pacing',
    tags: ['黄金3秒', '开场', '快节奏'],
    source: 'official',
  },
  {
    id: 'rhythm-slow-tension',
    category: 'rhythm',
    name: '慢镜头情绪拉满',
    nameEn: 'Slow-Motion Emotional Beat',
    description: '雨滴/发丝/衣袂缓动，配合内心独白或眼神揭秘。',
    promptSnippet:
      'graceful slow-motion movement, drifting rain droplets and subtle fabric motion, lingering emotional suspense',
    tags: ['情感', '独白', '慢动作'],
    source: 'official',
  },
  {
    id: 'rhythm-action-impact',
    category: 'rhythm',
    name: '动作打击顿挫感',
    nameEn: 'Action Impact Beat',
    description: '起势蓄力后骤然爆发，适合武侠/漫剧打斗与追逐场面。',
    promptSnippet:
      'explosive kinetic burst with crisp motion blur, sharp anticipation pose followed by decisive strike',
    tags: ['动作', '漫剧打斗', '爆发'],
    source: 'official',
  },

  // ======================== 相机 (Camera) ========================
  {
    id: 'cam-dolly-in-closeup',
    category: 'camera',
    name: '推近特写 (Dolly In)',
    nameEn: 'Slow Dolly-In Close-up',
    description: '稳定缓慢推进至人物眼部特写，放大微表情与心理震动。',
    promptSnippet:
      'smooth slow dolly-in camera movement closing into an expressive medium close-up, shallow 85mm f/1.4 depth of field',
    tags: ['推镜', '微表情', '特写'],
    source: 'official',
  },
  {
    id: 'cam-orbit-hero',
    category: 'camera',
    name: '环绕弧线运镜 (Orbit)',
    nameEn: 'Dramatic Orbit Arc',
    description: '半环绕人物旋转展示周遭环境变化与觉醒时刻。',
    promptSnippet:
      'cinematic 90-degree orbital camera arc around the subject, parallax background lights sweeping past',
    tags: ['环绕', '觉醒', '名场面'],
    source: 'official',
  },
  {
    id: 'cam-handheld-chase',
    category: 'camera',
    name: '手持呼吸跟拍',
    nameEn: 'Handheld Tracking Follow',
    description: '轻微真实呼吸抖动跟拍主角奔跑或潜行，代入感极强。',
    promptSnippet:
      'immersive handheld tracking shot following closely behind/beside the character, dynamic 35mm wide-angle energy',
    tags: ['跟拍', '追逐', '临场感'],
    source: 'official',
  },
  {
    id: 'cam-crane-reveal',
    category: 'camera',
    name: '升降大景揭示 (Crane Up)',
    nameEn: 'Crane Up Establishing Reveal',
    description: '从局部细节拉升展现整座霓虹都市或赛博长安城全貌。',
    promptSnippet:
      'sweeping crane-up camera reveal rising from street-level subject to panoramic glowing skyline',
    tags: ['空镜', '开篇', '大场面'],
    source: 'official',
  },
];

export const QUICK_PROMPT_TEMPLATES: Array<{
  id: string;
  label: string;
  modality: 'image' | 'video' | 'script' | 'audio';
  prompt: string;
}> = [
  {
    id: 'qp-short-drama-rain',
    label: '雨夜霓虹对峙开场',
    modality: 'image',
    prompt:
      '雨夜霓虹街头，身穿黑色风衣的冷峻侦探撑伞停步回头，潮湿柏油路面反射青蓝与琥珀霓虹光斑，9:16 电影级短剧首帧',
  },
  {
    id: 'qp-comic-changan',
    label: '赛博长安飞檐剑客',
    modality: 'image',
    prompt:
      '赛博长安夜色，朱雀大街上空全息灯笼矩阵闪烁，玄墨唐装剑客立于飞檐之上，左臂墨金机械义体泛起青铜微光，国风赛博漫剧画风',
  },
  {
    id: 'qp-i2v-dolly',
    label: '推镜+雨丝微风动效',
    modality: 'video',
    prompt:
      '镜头缓慢向人物眼部推近，细密雨丝斜落，风衣下摆与湿发随风轻晃，霓虹倒影在水面微微荡漾，神情从警惕转为震惊',
  },
  {
    id: 'qp-tts-suspense',
    label: '悬疑旁白配音',
    modality: 'audio',
    prompt: '“三年前那场雨夜，失踪的并不是一个人，而是整段被抹去的记忆。”',
  },
];
