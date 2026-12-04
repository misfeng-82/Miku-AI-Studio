/* 漫剧分镜规范 v3（底层规范唯一权威来源）
 *
 * 来源与取舍：
 *   · 结构骨架沿用本项目原有「15 秒一段 → 段内多镜」的两级结构（视频模型单次只能吃 10–15 秒）；
 *   · 镜头字段与硬门槛蒸馏自用户提供的墨笔 drama-studio 分镜方法论（三层结构、32 字段、
 *     台词时长下限、动作四段式、轴线/30° 规则、拆组规则），并按本项目的英文 id 体系重写；
 *   · 所有规则在这里集中一份，改这里等于改拆镜提示词、渲染提示词、校验器的全部口径。
 *
 * 为什么集中：过去规则散在 shotSpec.js（怎么问）、shots.mjs（怎么判）、前端（怎么显示），
 * 三处各写一份，改一处另两处就漂。现在只有这里一份，其余三处都从这里读。
 */

/* ---------------- 一、段规则 ---------------- */
export const SEG_RULE = Object.freeze({
  seconds: 15,          // 单段上限：视频模型一次生成的天花板
  minShots: 2,          // 一段最少 2 镜（1 镜到底不需要分段）
  maxShots: 8,          // 一段最多 8 镜，再多就是切碎了
  minSec: 3,            // 短段合法下限（不是每段都必须凑满 15）
  shotMin: 1,           // 单镜最短
  shotMax: 5,           // 单镜最长（台词重镜可到 5）
  quickMin: 1,          // 极短插入镜
  quickMax: 1.5,
  quickPerSeg: 2,       // 每段极短插入镜最多 2 个
  /** 台词时长下限：字数 ÷ 4.0 字每秒 + 1.8 秒（含气口与对方反应） */
  charPerSec: 4.0,
  lineOverhead: 1.8,
});

/** 一句台词需要的最短时长（秒）。判据与渲染共用，避免前后不一致 */
export function lineSeconds(line) {
  const n = String(line ?? '').replace(/[\s，。！？、；：""''（）《》〈〉…—·,.!?;:'"-]/g, '').length;
  if (!n) return 0;
  return Math.max(1.5, Math.round((n / SEG_RULE.charPerSec + SEG_RULE.lineOverhead) * 10) / 10);
}

/* ---------------- 二、受控词表（在 shots.mjs 的词表基础上补齐） ---------------- */
export const SHOT_SIZES_EXT = Object.freeze({
  establishing: '建立镜',
  'two-shot': '双人中景',
  insert: '局部特写',
  reaction: '反应近景',
});

export const SHOT_ANGLES = Object.freeze({
  eye: '平视',
  low: '仰拍',
  high: '俯拍',
  side: '侧面',
  back: '背面',
  pov: '主观',
});

export const COVERAGE_TYPES = ['建立', '主镜', '正打', '反打', '过肩', '插入', '反应', '空镜'];
export const HOOK_TYPES = ['信息钩', '情绪钩', '动作钩', '关系钩', '视觉钩'];
export const TRANSITIONS = ['硬切', '动作切', '叠化', '黑场', '声音先行'];
export const LENSES = ['24mm 广角', '35mm', '50mm', '85mm', '100mm 微距'];
export const FRAMES = ['三分', '中心', '前景遮挡', '高低差', '过肩', '对称'];

/* ---------------- 三、镜头字段（32 个，拆镜模型必须逐镜写） ---------------- */
export const BOARD_FIELDS = [
  ['no', '序号'],
  ['ep', '集'],
  ['scene', '场景名（必须来自资产表）'],
  ['purpose', '镜头目的：让观众看懂谁做了什么'],
  ['coverage', `覆盖类型：${COVERAGE_TYPES.join(' / ')}`],
  ['size', '景别'],
  ['angle', `机位：${Object.values(SHOT_ANGLES).join(' / ')}`],
  ['move', '运镜：写明跟随谁、何时动、往哪停'],
  ['lens', `焦段：${LENSES.join(' / ')}`],
  ['axisSide', '机位在轴线哪一侧（轴线左 / 轴线右 / 无轴线，同场对话保持同侧）'],
  ['eyeline', '视线落点（看画左 / 看画右 / 看对方眼睛 / 看道具 / 看画外）'],
  ['frame', `构图：${FRAMES.join(' / ')}`],
  ['focus', '焦点在谁或什么物件'],
  ['transition', `转场：${TRANSITIONS.join(' / ')}`],
  ['duration', '时长（秒）'],
  ['desc', '画面：时间 + 场景 + 景别运镜 + 角色动作表情 + 氛围'],
  ['start', '起幅：第一帧谁在哪、手在做什么、朝向、与谁相距多远'],
  ['end', '落幅：最后一帧停在哪、动作收在什么状态'],
  ['action', '动作链：起幅位置 → 主作用力（部位/方向/幅度/速度/接触点）→ 余波（衣料/器物/呼吸）'],
  ['performance', '表演：只写可观察动作与表情，不写心理、不写情绪标签'],
  ['eyeLife', '眼神生命：先落在哪、停多久、何时移开'],
  ['hook', `钩子：${HOOK_TYPES.join(' / ')}；每 3 镜至少 1 个`],
  ['micro', '4 秒以上镜头的秒点：0.0–1.0s / 1.0–3.0s / 3.0–4.0s 各做什么'],
  ['sound', '本镜可听见的现场声（按发生顺序，不写 BGM）'],
  ['staging', '走位：谁在画面左/中/右，从哪入画，面向谁，相距多远'],
  ['continuity', '连续性锁：服装、发型、道具、光位、轴线'],
  ['beat', '认领的剧本节拍：从「…」到「…」'],
  ['line', '该镜台词，原句照抄，没有就空串'],
  ['who', '说话角色名'],
  ['voiceover', '布尔：OS / VO / 内心 / 旁白 必须 true，现场对白 false'],
  ['chars', '画面内可见角色名数组（画外音说话人不入画就不写进来，单帧同框 ≤3）'],
  ['props', '道具名数组：只写本镜真实可见的道具'],
  ['characterForms', '角色版本映射 {"角色名":"版本名"}，多版本角色每镜必填'],
  ['groupBreak', '布尔：本镜要强制开一个新视频组时 true'],
];

/* ---------------- 四、硬门槛（拆镜必须自检，校验器逐条落地） ---------------- */
export const BOARD_GATES = [
  '每场第一个镜头必须是建立镜（全景/大远景，或另有一个交代空间的特写替代），且不承担长台词。',
  '180° 轴线：双人对话先定画左/画右，同场机位不越轴；越轴必须给过渡镜并说明意图。',
  '30° 规则：相邻两镜不得景别、机位、运镜三同，除非是刻意的动作切。',
  '对话优先正打 / 反打 / 过肩；听者要有反应镜，反应镜可以没有台词。',
  '关键道具、屏幕、签字、门缝、手指用插入特写，插入镜不重复演已演完的动作。',
  '动作连续：上一镜 end 的手、道具、站位、朝向必须是下一镜 start 的起点。',
  `台词容量：台词镜 duration ≥ 字数/4.0 + 1.8 秒；说不完拆成两镜接力或拆到下一段。`,
  '段总时长 ≤15 秒；按 duration 累计装段，装满或下一镜会超就收段；一段 2–8 镜，尾段可短。',
  '表演写「他在压力下做什么」，不写「他很伤心」；不写笑出声，只写嘴角与眼神。',
  '起幅、落幅、action、sound、purpose 缺一不可，不许五个字段写成同一句。',
  '节拍全覆盖：每场每个剧情节拍恰好被一镜认领，不重复、不跳过，镜头不跨场。',
  '单帧主要同框 ≤3 人；超出拆成「主行动者 / 见证反应 / 背景群像」。',
  '台词只写剧本原句中文普通话，逐字照抄，不添加、不改字、不翻译；who 必填。',
  '4 秒以上镜头必须写 micro 秒点。',
  '每 3 镜至少 1 个 hook，优先信息差、关系翻盘、动作威胁、视觉异常。',
  '声景随动作变化；对白、气口、停顿分层写；不写 BGM。',
  '本场镜头一般 6–12 个：多于 12 说明切碎，少于 6 说明漏节拍。',
  '角色多版本：同角色有多个 versions 时每镜必须写 characterForms；版本切换只发生在硬切点且分属两组。',
  '画外音一律 voiceover=true，画面内人物嘴唇不动，不做说话口型。',
  '同一句台词只出现在 line 一次，desc 不得复述，不得让听者复述。',
  'chars 只写画面内真实可见的人；单人镜头把其他角色锁在画外（不出现脸、肩、手、影子、倒影）。',
  'staging 逐镜写清谁在画内、谁在画外、相距多远、面向哪；禁止所有镜头都写「面向镜头」。',
  '不得出现英文台词、拼音、字母台词或外语混读。',
  'props 只挂本镜真实出现且 desc/action/line 明确写到的道具，换场必须重新判断。',
  '强制拆组：相邻镜人物集合完全不同，或从室内切到室外、群体切单人，后一镜必须 groupBreak=true。',
  'action 必须写 2–3 个连续可观察节拍，禁止「保持姿态 / 小幅手势」这类空话。',
  'action / performance 里不写角色名与身份词（战神/长老/众人），身份只写在 chars 与 characterForms。',
  '参考图一致：chars 里的角色必须有资产图，characterForms 指定版本，不在 action 里重复描写长相与服装。',
];

/* ---------------- 五、成片负面清单 ---------------- */
export const NEGATIVE = [
  '字幕', '台词文字', '水印', '游戏 CG 感', '动作僵硬', '人物变形', '穿模',
  '多指 / 少指', '跳切', '画面静止无运动', '英文台词 / 中英混杂 / 乱码人声',
  '同一句台词重复说两遍', 'OS / 内心独白用嘴说出来', '画外人物身体局部入画',
  '不同空间人物同框', '上下分屏 / 多宫格拼贴', '无关背景人声 / 即兴加词',
  '音效 / 环境声 / BGM / 配乐 / 氛围音乐',
].join('、');

/* ---------------- 六、风格体系 ----------------
 * 风格卡（12 种，含 8 真人 + 4 动画）集中在 assets/styleSkills.js，与 docs/style-skills/*.md 同源。
 * 这里的 REAL_STYLES / ANIME_STYLES 只保留"分类清单"职责，具体出图英文串统一从风格卡取。
 */
import { getStyleSkill } from './styleSkills.js';

/* 真人写实风格清单（仿真人短剧唯一推荐区） */
export const REAL_STYLES = [
  { id: 'cinematic', name: '电影写实', en: 'cinematic photorealistic live-action film still, natural skin texture, 35mm lens, soft directional key light, shallow depth of field, not anime, not illustration, not 3d render' },
  { id: 'urban-tv', name: '都市剧写实', en: 'modern Chinese urban TV drama look, photorealistic live-action, neutral color grade, natural window light, real human actor, not anime' },
  { id: 'docu', name: '纪实跟拍', en: 'documentary handheld realism, available light, slight grain, photorealistic, real human actor, no stylization, not anime' },
  { id: 'film-grain', name: '胶片质感', en: '35mm film still, visible grain, halation on highlights, muted warm shadows, photorealistic live-action, not anime' },
  { id: 'cn-drama', name: '国剧质感', en: 'Chinese premium TV drama still, photorealistic, clean skin with real texture, soft top light, restrained color, not anime' },
  { id: 'hk', name: '港风写实', en: 'Hong Kong cinema realism, neon practicals, deep shadows, photorealistic live-action, not anime' },
  { id: 'kr', name: '韩剧质感', en: 'Korean drama still, photorealistic, soft diffused light, low saturation, natural skin, not anime' },
  { id: 'short-drama', name: '短剧写实', en: 'vertical short-drama realism, photorealistic live-action, high contrast key light, fast pacing frame, not anime' },
];

export const ANIME_STYLES = ['动漫电影', '3D 国漫', '吉卜力动画', '赛博朋克', '国漫 3D 新风格', '赛璐璐手绘'];

/** 风格名 → 生图英文风格串。非真人风格也给出英文，避免中文长句被上游审核拦 */
export function styleEn(styleName) {
  const s = String(styleName ?? '').trim();
  /* 优先取风格卡（信息量比旧 REAL_STYLES.en 更足：光位 / 色彩 / 质感 / 镜头都写进同一串） */
  const card = getStyleSkill(s);
  if (card) return card.en;
  const hit = REAL_STYLES.find((x) => x.name === s || x.id === s);
  if (hit) return hit.en;
  if (/吉卜力|ghibli/i.test(s)) return 'Studio Ghibli hand-drawn animation style, soft natural colors, watercolor background, 2d animation';
  if (/赛璐璐|cel/i.test(s)) return 'cel-shaded 2d animation, flat color blocks, clean lineart';
  if (/3D|三维|国漫/i.test(s)) return 'stylized 3d cgi animation, clean materials, dramatic rim light';
  if (/动漫|漫画|二次元|日系/i.test(s)) return 'anime cel-shaded illustration style, clean lineart, 2d';
  return 'cinematic photorealistic live-action photography, real human actor with natural skin texture, not anime';
}

/** 是不是真人风格（决定资产图提示词走写实模板还是卡通模板） */
export function isRealStyle(styleName) {
  const s = String(styleName ?? '').trim();
  if (!s) return true;
  const card = getStyleSkill(s);
  if (card) return !card.anime;
  if (REAL_STYLES.some((x) => x.name === s || x.id === s)) return true;
  if (ANIME_STYLES.some((n) => s === n)) return false;
  return !/动漫|漫画|二次元|吉卜力|赛璐璐|国漫|3D 卡通|3D 国漫/.test(s);
}

/* ---------------- 七、资产 schema（中英双版：给人看中文，给模型发英文） ---------------- */
export const ASSET_SCHEMA = {
  character: {
    fields: ['id', 'name', 'role', 'appearance', 'styling', 'anchor', 'versions[]'],
    note: 'appearance 写五官/体态/年龄感，性格必须转成外在神态；anchor 是一句可复用的外形总述',
  },
  scene: {
    fields: ['id', 'location', 'time', 'prompt', 'lighting', 'anchors[]', 'summary'],
    note: '纯空景无人物；prompt 写前中后景、出入口、地面墙面、陈设相对位置；同地点不同时段算两个场景',
  },
  prop: {
    fields: ['id', 'name', 'type', 'description'],
    note: '只写物理外观（材质/颜色/形状/大小/新旧磨损），不写剧情用途',
  },
};

/** 群演/环境人物：不需要单独建资产，缺图也不拦出片 */
export const EXTRA_ROLES = /^(宾客|宾客们|众人|人群|董事|董事们|保镖|保镖们|保安|保安们|助理|助理们|服务生|服务员|路人|行人们|行人|记者|记者们|员工|员工们|主持|司仪|伴娘|伴郎|群演|群众|随从|手下|黑衣人|工作人员|观众|观众们|亲信|秘书|前台|司机)$/;
