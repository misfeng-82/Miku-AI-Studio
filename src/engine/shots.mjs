/* 分镜引擎 v2：15 秒段 + 段内子镜头。
 *
 * 结构：一集 → 多个 15 秒分镜段（segment）→ 每段 3–6 个子镜头（shot，约 3 秒一个）
 *      → 每段输出**一条**可直接喂 15 秒视频模型的提示词（时间轴格式）。
 *
 * 为什么要两级：视频模型单次生成上限 10–15 秒，一镜到底的短提示词管不住 15 秒里
 * 的节奏；按 15 秒一段写时间轴（0-3s / 3-6s …）能让模型按拍子走，段内子镜头
 * 则给人看、给剪辑对、给 I2V 首尾帧用。
 *
 * 模型负责创意（这场戏怎么切、每镜像什么），结构（段号、时长、词表、台词归位、
 * 时间轴完整）全部由这里确定性兜住。
 */
import { lineChars } from './script.mjs';
import { SEG_RULE, lineSeconds, EXTRA_ROLES, NEGATIVE, SHOT_ANGLES } from '../assets/dramaSpec.js';

export const SEG_SECONDS = SEG_RULE.seconds;
export const MAX_SEGMENTS = 12;

/* ---------------- 受控词表 ---------------- */
export const SHOT_SIZES = Object.freeze({
  'extreme-wide': '大远景',
  wide: '远景',
  medium: '中景',
  'medium-close': '中近景',
  'close-up': '特写',
  'extreme-close': '大特写',
  'over-shoulder': '过肩',
  pov: '主观',
  // v3 补齐：分镜方法论里的四类镜头，缺了模型只能拿「中景」硬凑
  establishing: '建立镜',
  'two-shot': '双人中景',
  insert: '局部特写',
  reaction: '反应近景',
});

export const CAMERA_MOVES = Object.freeze({
  static: '固定机位',
  'push-in': '推近',
  'pull-back': '拉远',
  'pan-left': '左摇',
  'pan-right': '右摇',
  'tilt-up': '上摇',
  'tilt-down': '下摇',
  tracking: '跟拍',
  orbit: '环绕',
  crane: '升降',
  handheld: '手持',
  zoom: '变焦',
});

const SIZE_ALIAS = {
  大远景: 'extreme-wide', 远景: 'wide', 全景: 'wide', 中景: 'medium',
  中近景: 'medium-close', 近景: 'medium-close', 特写: 'close-up', 大特写: 'extreme-close',
  过肩: 'over-shoulder', 主观: 'pov', 航拍: 'extreme-wide',
  建立镜: 'establishing', 建立: 'establishing', 空镜: 'establishing',
  双人中景: 'two-shot', 双人: 'two-shot',
  局部特写: 'insert', 插入特写: 'insert', 细节特写: 'insert',
  反应近景: 'reaction', 反应镜: 'reaction',
};
const MOVE_ALIAS = {
  固定: 'static', 固定机位: 'static', 静止: 'static', 推: 'push-in', 推近: 'push-in', 缓慢推近: 'push-in',
  拉: 'pull-back', 拉远: 'pull-back', 拉镜头: 'pull-back', 左摇: 'pan-left', 右摇: 'pan-right',
  摇: 'pan-right', 上摇: 'tilt-up', 下摇: 'tilt-down', 跟拍: 'tracking', 跟随: 'tracking',
  环绕: 'orbit', 升降: 'crane', 手持: 'handheld', 手持跟随: 'handheld', 变焦: 'zoom',
};

export const QUALITY_TAIL = '4K 超高清，面部清晰，五官稳定无畸形，人体结构正常比例自然，画面稳定无闪烁无重影';
const MOVE_SPLIT = /[+＋/、,，&]|\band\b/;

export const sizeLabel = (id) => SHOT_SIZES[id] ?? id;
export const moveLabel = (id) => CAMERA_MOVES[id] ?? id;

export function normSize(v) {
  const s = String(v ?? '').trim();
  if (!s) return 'medium';
  const key = s.toLowerCase().replace(/\s+/g, '-');
  if (SHOT_SIZES[key]) return key;
  if (SIZE_ALIAS[s]) return SIZE_ALIAS[s];
  const hit = Object.keys(SHOT_SIZES).find((k) => SHOT_SIZES[k] === s);
  return hit ?? 'medium';
}

export function normMove(v) {
  const s = String(v ?? '').trim();
  if (!s) return 'static';
  const first = s.split(MOVE_SPLIT)[0].trim();
  const key = first.toLowerCase().replace(/\s+/g, '-');
  if (CAMERA_MOVES[key]) return key;
  if (MOVE_ALIAS[first]) return MOVE_ALIAS[first];
  const hit = Object.keys(CAMERA_MOVES).find((k) => CAMERA_MOVES[k] === first);
  return hit ?? 'static';
}

/* ---------------- 归一化 ---------------- */
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const asText = (v) => (typeof v === 'string' ? v.trim() : '');
const r1 = (n) => Math.round(n * 10) / 10;

export function buildAnchors(outline) {
  const anchors = new Map();
  for (const c of outline?.characters ?? []) {
    // look 里不能带名字：群演桶的 desc 以「群演」开头，会把 no-name 门顶掉；
    // 桶的 desc 是资产层写死的说明，对分镜没有信息量，直接换成「群演/宾客」
    const bucket = c.name === '群演';
    const desc = bucket ? '' : (c.desc ?? '').split(/[。；;]/)[0]?.slice(0, 24) ?? '';
    const look = bucket
      ? '（群演/宾客）'
      : [c.role ? `（${c.role}）` : '', desc].filter(Boolean).join('').split(c.name ?? '\u0000').join('').replace('（）', '');
    anchors.set(c.id, { name: c.name, anchor: `${c.name}${look}`, look });
  }
  return anchors;
}

/** 从识别结果建 anchors：名字 + 未命名/身份短语（提示词里只出现编号） */
export function anchorsFromCast(cast) {
  const m = new Map();
  for (const c of cast?.characters ?? []) {
    const look = c.unnamed ? `（${c.name}）` : `（${c.role || '角色'}）`;
    m.set(c.id, { name: c.name, anchor: `${c.name}${look}`, look });
  }
  return m;
}

const nameToId = (outline) => {
  const m = new Map();
  for (const c of outline?.characters ?? []) if (c?.name) m.set(c.name, c.id);
  return m;
};
const idOf = (v) => {
  const s = String(v ?? '').trim();
  return /^C\d{2,}$/.test(s) ? s : '';
};

const ANGLE_ALIAS = { 平视: 'eye', 仰拍: 'low', 仰角: 'low', 俯拍: 'high', 俯角: 'high', 侧面: 'side', 侧方: 'side', 背面: 'back', 背后: 'back', 主观: 'pov' };

/** 机位角度归一（v3 新增字段，不参与旧门的判定） */
export function normAngle(v) {
  const s = String(v ?? '').trim();
  if (!s) return 'eye';
  const key = s.toLowerCase();
  if (SHOT_ANGLES[key]) return key;
  return ANGLE_ALIAS[s] ?? 'eye';
}

const oneLine = (v) => asText(v).replace(/\s*\n+\s*/g, ' ');

/* 局部分句：起幅取第一句、落幅取最后一句，别把整段画面描述抄两遍 */
const firstClause = (v) => oneLine(v).split(/[。；;]/)[0].trim();
const lastClause = (v) => oneLine(v).split(/[。；;]/).filter(Boolean).slice(-1)[0]?.trim() ?? '';

/** 子镜头：一镜一个主动作、一个运镜、2–5 秒 */
function normalizeShot(r, { segIndex, k, ep, names, defaultSec, sceneIndex }) {
  const castIn = Array.isArray(r?.cast) ? r.cast : [r?.speaker];
  const cast = [...new Set(castIn.map((x) => idOf(x) || names.get(String(x ?? '').trim()) || '').filter(Boolean))];
  const speaker = idOf(r?.speaker) || names.get(String(r?.speaker ?? '').trim()) || cast[0] || '';
  const motion = (Array.isArray(r?.motion) ? r.motion : String(r?.motion ?? '').split(/[,，、]/))
    .map((x) => String(x ?? '').trim()).filter(Boolean).slice(0, 5);
  const lineStr = asText(r?.line ?? r?.dialogue);
  /* 台词容量：与门检查 lineSeconds 同一公式，避免「镜头自己按 2.9 秒、检查按 3.6 秒」两套口径互相打脸 */
  const lineSec = lineStr ? lineSeconds(lineStr) : 0;
  const sec = r1(clamp(Math.max(Number(r?.sec ?? r?.duration) || defaultSec, lineSec), SEG_RULE.shotMin, SEG_RULE.shotMax));
  const base = {
    id: `E${String(ep).padStart(2, '0')}-G${String(segIndex).padStart(2, '0')}-${String(k).padStart(2, '0')}`,
    index: k,
    /* 镜头必须记住自己在第几场：段提示词的「第 X 场」、场景覆盖门都靠它 */
    sceneIndex: Number(sceneIndex ?? r?.sceneIndex ?? r?.scene) || 1,
    sec,
    size: normSize(r?.size),
    move: normMove(r?.move ?? r?.camera),
    visual: asText(r?.visual ?? r?.description ?? r?.frame),
    speaker,
    cast,
    line: lineStr,
    tone: asText(r?.tone),
    motion,
    lighting: asText(r?.lighting ?? r?.light),
    env: asText(r?.env ?? r?.environment),
    props: Array.isArray(r?.props) ? r.props.map(String).filter(Boolean) : [],
    /* ---- v3 新增 20 个字段：一镜一个摄影决策，缺了就是残的 ---- */
    purpose: oneLine(r?.purpose),
    coverage: oneLine(r?.coverage),
    angle: normAngle(r?.angle),
    lens: oneLine(r?.lens),
    axisSide: oneLine(r?.axisSide),
    eyeline: oneLine(r?.eyeline),
    frame: oneLine(r?.frame ?? r?.framing),
    focus: oneLine(r?.focus),
    transition: oneLine(r?.transition),
    start: oneLine(r?.start),
    end: oneLine(r?.end),
    action: oneLine(r?.action),
    performance: oneLine(r?.performance),
    eyeLife: oneLine(r?.eyeLife ?? r?.eye),
    hook: oneLine(r?.hook),
    micro: asText(r?.micro),
    sound: oneLine(r?.sound),
    staging: oneLine(r?.staging),
    continuity: oneLine(r?.continuity),
    beat: oneLine(r?.beat),
    voiceover: r?.voiceover === true || r?.voiceover === 'true',
    characterForms: (r?.characterForms && typeof r.characterForms === 'object' && !Array.isArray(r.characterForms))
      ? Object.fromEntries(Object.entries(r.characterForms).map(([a, b]) => [String(a), String(b)]))
      : {},
    groupBreak: r?.groupBreak === true || r?.groupBreak === 'true',
    source: oneLine(r?.source),
  };

  /* ---- 空字段本地兜底：宁可给一个合理的默认，也不让提示词断行（真模型给了值就一律用真值）----
   * 为什么必须兜底：没接文本模型、或模型漏字段时，旧代码直接留空，渲染出来只有「动作表情 / 台词 / 防穿帮」三行，
   * 视频模型拿不到起幅落幅、表演、秒点、连续性，成片就会出现「同一段里衣服变、动作重起」。
   * 每条被补的字段记在 base.auto 里，分镜体检据此提示「这段没走模型」，不假装是 AI 写的。 */
  const auto = {};
  const fill = (key, val) => { if (!base[key] && val) { base[key] = val; auto[key] = 1; } };
  const who = castIn.map((x) => String(x ?? '').trim()).filter(Boolean).join('、') || '主体';
  const head = firstClause(base.visual);
  const tail = lastClause(base.visual);
  const COV_BY_SIZE = {
    establishing: '建立', wide: '主镜', 'extreme-wide': '建立', full: '主镜', medium: '主镜',
    'medium-close': '正打', 'two-shot': '过肩', 'over-shoulder': '过肩', 'close-up': '插入',
    'extreme-close': '插入', insert: '插入', reaction: '反应', pov: '主镜',
  };
  const LENS_BY_SIZE = {
    'extreme-wide': '24mm 广角', wide: '24mm 广角', establishing: '24mm 广角', full: '35mm',
    medium: '50mm', 'two-shot': '50mm', 'medium-close': '85mm', 'over-shoulder': '85mm',
    'close-up': '100mm 微距', 'extreme-close': '100mm 微距', insert: '100mm 微距',
    reaction: '85mm', pov: '35mm',
  };
  fill('purpose', base.line ? `把这句「${base.line.slice(0, 12)}」交出去` : `交代 ${who} 此刻状态：${head.slice(0, 26)}`);
  fill('coverage', COV_BY_SIZE[base.size] || '主镜');
  fill('lens', LENS_BY_SIZE[base.size] || '50mm');
  fill('frame', base.size === 'two-shot' || base.size === 'over-shoulder' ? '过肩' : '三分');
  fill('focus', `焦点在 ${who} 面部`);
  fill('transition', '硬切');
  fill('axisSide', '轴线右（同段不越轴）');
  fill('start', `${head || `${who} 就位`}（第一帧）`);
  fill('end', `${tail || '动作收住'}（最后一帧定格）`);
  /* 兜底动作优先写剧本原文：英文模板（subject moves slightly）喂给视频模型等于没写 */
  fill('action', base.visual ? `${firstClause(base.visual)}，动作连贯推进、不重起势` : `${who} 保持站位，只有呼吸与视线变化`);
  fill('performance', base.line ? '台词自然口语化，情绪随内容走，不喊不演' : '表情克制，靠呼吸与视线传递情绪');
  fill('eyeLife', '视线稳定，不飘忽');
  if (base.sec >= 4) fill('micro', `第 ${Math.max(0.8, base.sec - 0.6).toFixed(1)}s 处眼神或呼吸有一次变化`);
  fill('sound', `环境底噪：${base.env || '本段场景'} 的远景声（仅作画面参考，不生成音频）`);
  fill('staging', '沿用本段站位锚点，不额外换位');
  fill('continuity', '服装、发型、配饰与上一镜一致，道具位置不变');
  fill('hook', k % 3 === 0 ? `镜头钩子：让观众想知道「${base.line ? base.line.slice(0, 10) : `${who} 接下来会怎样`}」` : '');
  base.auto = auto;
  return base;
}

/**
 * 平铺镜头 → 按累计时长装段（v3 改法：不再「每 5 个一组」）
 * 规则：装满 15 秒、或下一镜会超、或换场、或超过 8 镜就收段；尾段可短。
 */
function packShotsByDuration(shots) {
  const groups = [];
  let cur = [], curSec = 0, curScene = null;
  for (const s of shots) {
    const sec = Number(s?.sec ?? s?.duration) || 3;
    const scene = s?.sceneIndex ?? s?.scene;
    const sceneChanged = cur.length && scene != null && curScene != null && String(scene) !== String(curScene);
    if (cur.length && (curSec + sec > SEG_RULE.seconds || cur.length >= SEG_RULE.maxShots || sceneChanged)) {
      groups.push({ shots: cur, sec: r1(curSec), sceneIndex: curScene });
      cur = []; curSec = 0;
    }
    cur.push(s); curSec += sec;
    if (scene != null) curScene = scene;
  }
  if (cur.length) groups.push({ shots: cur, sec: r1(curSec), sceneIndex: curScene });
  return groups;
}

/**
 * 模型返回 → 合法段数组。兼容三种形状：
 *   {segments:[{shots:[...]}]} / {shots:[...]}（按累计时长装段）/ 直接数组
 */
/** 模型偶尔把两场戏塞进同一段；按场拆开，避免一段视频里跨场景换景 */
function splitCrossScene(groups) {
  const out = [];
  for (const g of groups ?? []) {
    const shots = Array.isArray(g?.shots) ? g.shots : Array.isArray(g?.cuts) ? g.cuts : [];
    if (!shots.length) { out.push(g); continue; }
    const byScene = new Map();
    for (const s of shots) {
      const si = Number(s?.sceneIndex ?? s?.scene ?? 1) || 1;
      if (!byScene.has(si)) byScene.set(si, []);
      byScene.get(si).push(s);
    }
    if (byScene.size <= 1) { out.push(g); continue; }
    for (const [si, list] of byScene) {
      out.push({ ...g, sceneIndex: si, shots: list, cuts: undefined, sec: undefined, prompt: '' });
    }
  }
  return out;
}

export function normalizeSegments(raw, { ep = 1, episode = null, outline = null, anchors = null, cast = null } = {}) {
  const names = cast?.characters?.length
    ? new Map(cast.characters.flatMap((c) => [[c.name, c.id], ...(c.aliases ?? []).map((a) => [a, c.id])]))
    : nameToId(outline);
  const anchorMap = anchors ?? buildAnchors(outline);
  const sceneCount = Math.max(1, episode?.scenes?.length ?? 1);

  let groups = [];
  if (Array.isArray(raw?.segments)) groups = raw.segments;
  else if (Array.isArray(raw)) groups = raw;
  else if (Array.isArray(raw?.shots)) groups = packShotsByDuration(raw.shots);
  groups = splitCrossScene(groups);

  // 段与段之间要接上：把上一段的末镜交给下一段，提示词里的「衔接说明」才有真内容
  let prevSeg = null;
  return groups.slice(0, MAX_SEGMENTS).map((g, gi) => {
    const segIndex = gi + 1;
    const rawScene = Number(g?.sceneIndex ?? g?.scene ?? 1);
    const sceneIndex = clamp(Number.isFinite(rawScene) ? Math.round(rawScene) : 1, 1, sceneCount);
    const rawShots = Array.isArray(g?.shots) ? g.shots : Array.isArray(g?.cuts) ? g.cuts : [];
    const shotSecSum = r1(rawShots.reduce((a, s) => a + (Number(s?.sec ?? s?.duration) || 0), 0));
    const sec = r1(clamp(Number(g?.sec) || shotSecSum || SEG_SECONDS, SEG_RULE.minSec, SEG_RULE.seconds));
    const defaultSec = r1(Math.min(SEG_RULE.shotMax, Math.max(2, sec / Math.max(1, rawShots.length))));
    const shots = rawShots.slice(0, SEG_RULE.maxShots).map((s, si) => normalizeShot(s, { segIndex, k: si + 1, ep, names, defaultSec, sceneIndex: s?.sceneIndex ?? s?.scene ?? sceneIndex }));
    const cast = [...new Set(shots.flatMap((s) => s.cast))];
    const seg = {
      id: `E${String(ep).padStart(2, '0')}-G${String(segIndex).padStart(2, '0')}`,
      index: segIndex,
      sceneIndex,
      sec,
      beat: asText(g?.beat),
      env: asText(g?.env ?? g?.environment ?? shots.find((s) => s.env)?.env),
      lighting: asText(g?.lighting ?? g?.light ?? shots.find((s) => s.lighting)?.lighting),
      cast,
      shots,
      blocking: asText(g?.blocking),
      refs: { C: cast, S: [`S${String(sceneIndex).padStart(2, '0')}`], P: [] },
      prompt: asText(g?.prompt),
    };
    // 无条件按摄制单模板重写：模型自己写的 prompt 不带视频约束（禁字幕/音效）和段间衔接，
    // 只有走这里，每一段才会稳定带上这两条。镜头细节仍来自 seg.shots，不会丢。
    seg.prompt = renderSegmentPrompt(seg, { anchors: anchorMap, sceneName: episode?.scenes?.[sceneIndex - 1]?.name, prevSeg });
    prevSeg = seg;
    return seg;
  });
}

/** 段提示词：按「视频约束 / 场景 / 人物 / 道具 / 站位 / 镜头1-N」的摄制单结构输出 */
export function renderSegmentPrompt(seg, { anchors = new Map(), sceneName = '', prevSeg = null } = {}) {
  const shots = seg.shots ?? [];
  const n = shots.length;
  const castIds = seg.cast ?? [];
  const nameOf = (id) => anchors.get(id)?.name ?? id;
  const castRows = castIds.map((id) => {
    const a = anchors.get(id);
    const look = a?.look ? a.look.replace(/^（|）$/g, '') : '角色';
    return `@[${id}_${nameOf(id)}-初始版] 是 ${nameOf(id)}（${look}）`;
  });
  const unnamedIds = castIds.filter((id) => /群演|保姆|护士|医生|助理|秘书|保安|司机|宾客|路人|管家|警察/.test(nameOf(id)));
  const outIds = [...new Set([...anchors.keys()].filter((id) => !castIds.includes(id)))].slice(0, 6);

  // 站位：模型给了就用，没给按出场顺序左右分
  const [lead, rival] = castIds;
  const blocking = seg.blocking
    || (castIds.length >= 2
      ? `${nameOf(lead)} 在画面左侧（面朝右）；${nameOf(rival)} 在画面右侧（面朝左）；两人相距约一臂，轴线不越、不镜像翻转。`
      : `${nameOf(lead) ?? '主体'} 居于画面中央偏左，面朝画面右侧。`);

  const prevEndText = prevSeg
    ? String(((prevSeg.shots ?? []).slice(-1)[0] ?? {}).end
      || ((prevSeg.shots ?? []).slice(-1)[0] ?? {}).visual
      || '上一段收尾动作').replace(/\s+/g, ' ').slice(0, 110)
    : '';
  const prevLine = prevSeg
    ? (Number(prevSeg.sceneIndex) !== Number(seg.sceneIndex)
      ? `上一段（${prevSeg.id}）收在第 ${prevSeg.sceneIndex} 场，落幅 —— ${prevEndText}；本段进入第 ${seg.sceneIndex} 场（换场）：同一批角色的服装与配饰保持不变，但机位、光线、空间按本场重建；开场镜用建立镜交代新空间，不要沿用上一场的地形与背景。`
      : `紧接上一段（${prevSeg.id}）落幅 —— ${prevEndText}；本段首帧必须直接延续这个画面：同一场景、同一机位方向、同一身服装与站位，人物动作从上一段结束处继续，禁止重新起势、禁止跳切换景。`)
    : '本段为本集开段，从场景建立镜起。';

  const propLine = (shots.flatMap((x) => x.props ?? []).filter(Boolean).length)
    ? `关键道具：${[...new Set(shots.flatMap((x) => x.props ?? []))].join('、')}；位置与光泽全程不变，只在指定镜头发生一次接触。`
    : '本段无关键道具；人物手部状态按各镜说明保持，不凭空出现物件。';

  // env 只保留「地点 + 环境」，人物动作/站位交给镜头，避免「构图」里重复整句
  const envClean = String(seg.env || '室内场景').split('；')[0].split(/[，,]/)[0];
  const lightClean = String(seg.lighting || '自然光').split('，')[0];

  const lines = [
    '[视频约束]',
    '1. 画面中禁止出现任何形式的字幕、台词文字、贴纸与水印（含 AI 自动生成的字幕）',
    '2. 禁止生成任何音效、环境声、背景音乐（BGM）、配乐与氛围音乐，成片一律静音交后期',
    `3. 画质：${'4K 超高清，面部清晰，五官稳定无畸形，人体结构正常，画面稳定无闪烁无重影'}`,
    '',
    '[场景设定]',
    `@<图1> ${envClean}；${lightClean}`,
    `@<图2> ${sceneName || `第 ${seg.sceneIndex} 场`}`,
    '',
    '[人物设定]',
    ...(castRows.length ? castRows : ['@[主体-初始版] 是 主体']),
    ...(unnamedIds.length ? [`（未命名角色：${unnamedIds.map(nameOf).join('、')}，按身份设定外观，不编造姓名）`] : []),
    '',
    '[道具设定]',
    propLine,
    '',
    `## 第${seg.index ?? 1}段・站位设定（镜头 1-${n} 共用锚点）`,
    `- **衔接说明**：${prevLine}`,
    `- **构图**：${blocking}`,
    `- **背景**：${envClean}；段内全程不换景。`,
    `- **位置锚点**：${sceneName || `第 ${seg.sceneIndex} 场`}；机位在本段全程一致，禁止左右镜像翻转。`,
    `- **前景**：画面下缘虚化的地面或桌面。`,
    `- **道具锚点**：${propLine}`,
    `- **角色范围**：镜头内只出现 ${castIds.map(nameOf).join('、') || '主体'}${outIds.length ? `；${outIds.map(nameOf).join('、')} 不入画` : ''}。`,
    `- **光线连续性**：${lightClean} 全程一致，受光面与阴影位置不跳变。`,
    '',
  ];

  const angleLabel = (id) => SHOT_ANGLES[id] ?? '平视';
  /** 字段太长会把视频模型带跑偏：按行截断，保住信息骨架 */
  const cut = (s, n = 96) => {
    const t = String(s ?? '').replace(/\s+/g, ' ').trim();
    return t.length > n ? `${t.slice(0, n)}…` : t;
  };
  /** 台词剥离：动作描述里混进台词原文 / 说话人前缀时，视频模型会把整句念出来（重复配音）
   *  这里只扣掉「台词原文与说话人冒号前缀」，正文里的角色名照留。 */
  const stripLine = (text, s) => {
    let t = String(text ?? '');
    const line = String(s?.line ?? '').trim();
    if (line) {
      const esc = (v) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      t = t.replace(new RegExp(esc(line), 'g'), '');
      line.split(/[，。！？；、]/).map((x) => x.trim()).filter((x) => x.length >= 3)
        .forEach((p) => { t = t.replace(new RegExp(esc(p), 'g'), ''); });
    }
    const sp = nameOf(s?.speaker) || '';
    if (sp) {
      const esc = (v) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      t = t.replace(new RegExp(`^${esc(sp)}(?:[（(][^）)]*[）)])?\\s*[：:]\\s*`, ''), '');
    }
    return t.replace(/^[：:，,。；;\s]+/, '').replace(/[，,；;]{2,}/g, '；').replace(/\s{2,}/g, ' ').trim();
  };

  shots.forEach((s, i) => {
    const who = (s.cast ?? []).map(nameOf).join('、') || nameOf(castIds[0]) || '主体';
    const dialogue = s.line
      ? `${nameOf(s.speaker) || who}（${s.tone || '按原文语气'}）：「${s.line}」`
      : '[无台词]';
    const guard = [
      s.line ? '台词原文照读、口型同步' : '',
      '服装与配饰全程一致，不出现第二套',
      '画面内不出现拍摄设备、工作人员与多余人物',
    ].filter(Boolean).join('；');
    const head = `## 第${seg.index ?? 1}段・镜头 ${i + 1} 【${sizeLabel(s.size)}・${angleLabel(s.angle)}・${moveLabel(s.move)}】`;
    const row = [
      head,
      `- **时长**：${s.sec}s（本段合计 ${seg.sec}s）`,
      s.purpose ? `- **这镜要讲清**：${cut(s.purpose)}` : '',
      s.start ? `- **起幅（第一帧）**：${cut(stripLine(s.start, s))}` : '',
      s.end ? `- **落幅（最后一帧）**：${cut(stripLine(s.end, s))}` : '',
      `- **动作表情**：${cut(stripLine(s.action || s.visual || '按剧本动作', s), 120)}${s.motion?.length ? `；运动：${s.motion.join('、')}` : ''}`,
      s.performance ? `- **表演**：${cut(stripLine(s.performance, s), 90)}${s.eyeLife ? `；眼神：${cut(s.eyeLife, 40)}` : ''}` : '',
      s.micro ? `- **秒点**：${cut(stripLine(s.micro, s), 90)}` : '',
      `- **台词**：${dialogue}`,
      s.sound ? `- **现场声**：${cut(s.sound, 60)}` : '',
      s.continuity ? `- **连续性**：${cut(s.continuity, 80)}` : '',
      `- **防穿帮**：${guard}。`,
      '',
    ].filter(Boolean);
    lines.push(...row);
  });

  return lines.join('\n').trim();
}

/* ---------------- 分镜体检（给前端逐条显示，不阻断生成） ---------------- */
/**
 * 把 28 条硬门槛里「能确定性判出来」的部分落成问题清单：
 * 只报能指出具体镜头的问题，不猜、不误报群演。
 * level=bad 说明这条不改，成片大概率废；level=warn 是能在剪辑上补的。
 */
export function boardCheck(segments, { anchors = new Map(), episode = null } = {}) {
  const warns = [];
  const nameOf = (id) => anchors.get(id)?.name ?? String(id ?? '');
  const sceneCount = Math.max(1, episode?.scenes?.length ?? 1);
  const SIZE_ORDER = {
    'extreme-wide': 0, establishing: 0, wide: 1, medium: 2, 'two-shot': 2,
    'medium-close': 3, 'over-shoulder': 3, reaction: 3, 'close-up': 4, insert: 4, 'extreme-close': 5,
  };
  const isNamed = (s) => !!String(s ?? '').trim();

  for (const seg of segments ?? []) {
    const shots = seg.shots ?? [];
    const sum = r1(shots.reduce((a, s) => a + (Number(s.sec) || 0), 0));
    const sid = seg.id ?? `第${seg.index}段`;

    if (!shots.length) { warns.push({ level: 'bad', seg: sid, shot: '', msg: '这一段没有镜头' }); continue; }

    // 兜底字段不能假装是模型写的：整段大面积 auto 时明说，免得误以为「体检全绿 = 规范到位」
    const autoN = shots.reduce((a, s) => a + Object.keys(s.auto ?? {}).length, 0);
    if (autoN >= shots.length * 2) {
      warns.push({ level: 'warn', seg: sid, shot: '', msg: `本段 ${autoN} 个字段是本地兜底补的（没走文本模型），接入模型后重拆才作数` });
    }
    if (sum > SEG_RULE.seconds + 2) warns.push({ level: 'bad', seg: sid, shot: '', msg: `段内合计 ${sum}s 超过 ${SEG_RULE.seconds}s 上限，视频模型会截断或加速` });
    else if (sum > SEG_RULE.seconds + 0.1) warns.push({ level: 'warn', seg: sid, shot: '', msg: `段内合计 ${sum}s 略超 ${SEG_RULE.seconds}s 上限，成片尾帧会磨掉一点` });
    if (sum < SEG_RULE.minSec) warns.push({ level: 'warn', seg: sid, shot: '', msg: `段内合计只有 ${sum}s，太短的段建议并入相邻段` });
    if (shots.length > SEG_RULE.maxShots) warns.push({ level: 'warn', seg: sid, shot: '', msg: `一段 ${shots.length} 镜，超过 ${SEG_RULE.maxShots} 镜属于切碎` });
    if (shots.length < SEG_RULE.minShots) warns.push({ level: 'warn', seg: sid, shot: '', msg: '一段只有 1 镜，等于一镜到底，节奏没法控' });
    if (Number(seg.sceneIndex) > sceneCount) warns.push({ level: 'warn', seg: sid, shot: '', msg: `场景号 ${seg.sceneIndex} 超出本集场次数 ${sceneCount}` });

    const firstSize = shots[0]?.size;
    if (SIZE_ORDER[firstSize] != null && SIZE_ORDER[firstSize] > 2) {
      warns.push({ level: 'warn', seg: sid, shot: '镜1', msg: '开段不是全景/大远景，空间还没建立（若另给了一个交代空间的特写，可忽略）' });
    }

    shots.forEach((s, i) => {
      const no = `镜${i + 1}`;
      if (!String(s.visual ?? '').trim()) warns.push({ level: 'bad', seg: sid, shot: no, msg: '没有画面描述' });
      if (!Number(s.sec)) warns.push({ level: 'bad', seg: sid, shot: no, msg: '没有有效时长' });
      else if (Number(s.sec) < 1) warns.push({ level: 'warn', seg: sid, shot: no, msg: '时长小于 1 秒，模型演不完' });
      else if (Number(s.sec) > SEG_RULE.shotMax && !s.line) warns.push({ level: 'warn', seg: sid, shot: no, msg: `无台词镜 ${s.sec}s 超过 ${SEG_RULE.shotMax}s，建议拆镜` });
      if (s.line) {
        const need = lineSeconds(s.line);
        if (Number(s.sec || 0) < need) warns.push({ level: 'bad', seg: sid, shot: no, msg: `台词约需 ${need}s，当前 ${s.sec}s 说不完` });
      }
      if (!s.start || !s.end) warns.push({ level: 'warn', seg: sid, shot: no, msg: '缺起幅或落幅，视频模型会自己乱动，段间也接不住' });
      if (!s.purpose) warns.push({ level: 'warn', seg: sid, shot: no, msg: '缺镜头目的，改稿时看不出为什么拍这一镜' });
      if (!s.coverage) warns.push({ level: 'warn', seg: sid, shot: no, msg: '缺覆盖类型（建立/主镜/正打/反打/过肩/插入/反应/空镜）' });
      if (!s.lens || !s.frame) warns.push({ level: 'warn', seg: sid, shot: no, msg: '缺焦段或构图，构图会交给模型乱猜' });
      if (!s.beat) warns.push({ level: 'warn', seg: sid, shot: no, msg: '没有认领剧本节拍，容易漏戏' });
      if (Number(s.sec) >= 4 && !String(s.micro ?? '').trim()) warns.push({ level: 'warn', seg: sid, shot: no, msg: `4 秒以上镜头缺秒点 micro` });
      if ((s.cast ?? []).length > 3) warns.push({ level: 'warn', seg: sid, shot: no, msg: '单帧主要同框超过 3 人，建议拆主行动/见证/背景' });
      if (!s.sound) warns.push({ level: 'warn', seg: sid, shot: no, msg: '缺现场声，成片会静得像摆拍' });
      if (!s.staging) warns.push({ level: 'warn', seg: sid, shot: no, msg: '缺走位，人物会站到不该站的位置' });

      const unnamed = (s.cast ?? []).filter((id) => EXTRA_ROLES.test(nameOf(id)));
      if (unnamed.length) warns.push({ level: 'warn', seg: sid, shot: no, msg: `群演不单独建资产：${unnamed.map(nameOf).join('、')}（可忽略，仅提示）` });

      if (i > 0) {
        const p = shots[i - 1];
        if (p.size === s.size && p.angle === s.angle && p.move === s.move) {
          warns.push({ level: 'warn', seg: sid, shot: no, msg: '与上一镜同景别/同机位/同运镜，节奏会平' });
        }
        if (p.axisSide && s.axisSide && p.axisSide !== s.axisSide && (s.line || p.line)) {
          warns.push({ level: 'warn', seg: sid, shot: no, msg: '相邻台词镜轴线侧变化，检查是否越轴' });
        }
        if (p.coverage === '反打' && s.coverage === '反打') {
          warns.push({ level: 'warn', seg: sid, shot: no, msg: '连续两个反打，缺正打或过肩过渡' });
        }
      }
    });

    const hasLine = shots.some((s) => s.line);
    const hasReaction = shots.some((s) => s.coverage === '反应' || s.size === 'reaction');
    if (hasLine && !hasReaction) warns.push({ level: 'warn', seg: sid, shot: '', msg: '有对白但没有听者反应镜，会变成各说各话' });
    const hasHook = shots.some((s) => s.hook);
    if (shots.length >= 3 && !hasHook) warns.push({ level: 'warn', seg: sid, shot: '', msg: '3 镜以上没有任何钩子，这一段没有抓力' });
  }
  return warns;
}

/* ---------------- 结构门（11 条） ---------------- */
export function gateReport(segments, { episode = null, outline = null, cast = null } = {}) {
  const gates = [];
  const add = (id, label, ok, detail = '') => gates.push({ id, label, ok, detail });
  const segs = Array.isArray(segments) ? segments : [];
  const shots = segs.flatMap((s) => s.shots ?? []);
  // 「群演」是桶标签不是人名：提示词里写它不算违规
  // 只拦"人名"：护士/保姆这类未命名角色写身份词是正常的，不算违规
  const names = (cast?.characters?.length
    ? cast.characters.filter((c) => !c.unnamed).map((c) => c.name)
    : (outline?.characters ?? []).map((c) => c?.name))
    .filter((n) => n && n.length >= 2 && n !== '群演');
  const sceneCount = Math.max(1, episode?.scenes?.length ?? 1);

  add('seg-count', `段数 1–${MAX_SEGMENTS}`, segs.length >= 1 && segs.length <= MAX_SEGMENTS, `${segs.length} 段`);

  /* 段长门只卡「模型会被截断」的一头：换场收尾段本来就短，硬要求 14 秒等于逼人跨场凑戏 */
  const overSeg = segs.filter((s) => Number(s.sec) > 16.5);
  const stubSeg = segs.filter((s) => Number(s.sec) < 2.5);
  add('seg-sec', '每段 2.5–16.5 秒（14–16 为理想）', overSeg.length === 0 && stubSeg.length === 0,
    [...overSeg.map((s) => `${s.id} ${s.sec}s 偏长`), ...stubSeg.map((s) => `${s.id} ${s.sec}s 偏短`)].slice(0, 3).join('；'));

  const badCount = segs.filter((s) => (s.shots ?? []).length < 3 || (s.shots ?? []).length > 6);
  add('sub-count', '每段 3–6 个子镜头', badCount.length === 0, badCount.slice(0, 3).map((s) => `${s.id} ${(s.shots ?? []).length}镜`).join('；'));

  const badSum = segs.filter((s) => Math.abs((s.shots ?? []).reduce((n, x) => n + (Number(x.sec) || 0), 0) - s.sec) > 1.5);
  add('sub-sec', '子镜头时长合计 = 段时长（±1.5s）', badSum.length === 0,
    badSum.slice(0, 3).map((s) => `${s.id} 子镜合计 ${r1((s.shots ?? []).reduce((n, x) => n + (Number(x.sec) || 0), 0))}s / 段 ${s.sec}s`).join('；'));

  const badSize = shots.filter((s) => !SHOT_SIZES[s.size]);
  add('size', '景别在受控词表内', badSize.length === 0, badSize.slice(0, 3).map((s) => s.id).join('、'));

  const badMove = shots.filter((s) => !CAMERA_MOVES[s.move]);
  add('camera', '运镜在受控词表内且单值', badMove.length === 0, badMove.slice(0, 3).map((s) => s.id).join('、'));

  const covered = new Set(segs.map((s) => s.sceneIndex));
  const missing = [];
  for (let i = 1; i <= sceneCount; i += 1) if (!covered.has(i)) missing.push(i);
  add('coverage', '每场至少 1 段', missing.length === 0, missing.length ? `第 ${missing.join('、')} 场没有镜头` : '');

  // 台词归位：缺句按「归一化文本」查，重复按「说话人 + 台词」查。
  // 长独白常被模型拆成两三句说，所以按「前 12 字是否出现」判在不在，而不是逐字全等。
  const norm = (t) => String(t ?? '').replace(/[\s，。！？；：、,.!?;:"“”「」『』—…]/g, '');
  const keyOf = (speaker, line) => `${speaker ?? ''}|${norm(line)}`;
  const wantLines = new Map(); // norm → 原句
  const wantPairs = new Map();
  for (const sc of episode?.scenes ?? []) {
    for (const b of sc.flow ?? []) {
      const text = typeof b?.line === 'string' ? b.line.trim() : '';
      if (!text) continue;
      wantLines.set(norm(text), text);
      const k = keyOf(b.speaker, text);
      wantPairs.set(k, (wantPairs.get(k) ?? 0) + 1);
    }
  }
  const gotLines = new Set();
  const gotPairs = new Map();
  for (const s of shots) {
    if (!s.line) continue;
    gotLines.add(norm(s.line));
    if (!s.speaker) continue;
    const k = keyOf(s.speaker, s.line);
    gotPairs.set(k, (gotPairs.get(k) ?? 0) + 1);
  }
  const allNorm = [...gotLines].join('\n');
  const lost = [...wantLines.entries()]
    .filter(([n, raw]) => !gotLines.has(n) && !(n.length >= 12 && allNorm.includes(n.slice(0, 12))))
    .map(([, raw]) => raw);
  const dup = [...gotPairs.entries()]
    .filter(([k, n]) => n > (wantPairs.get(k) ?? 0) && n > 1)
    .map(([k]) => k.split('|')[1].slice(0, 16));
  add('line-once', '每句台词都落进镜头且不重复', lost.length === 0 && dup.length === 0,
    [lost.length ? `缺 ${lost.length} 句（${lost.slice(0, 2).join(' / ')}）` : '', dup.length ? `多出 ${dup.length} 句（${dup.slice(0, 2).join(' / ')}）` : ''].filter(Boolean).join('；'));

  // 子镜头字段：画面 / 动作 / 光线 缺一个，这一镜就拍不出来
  const thin = shots.filter((s) => lineChars(s.visual) < 4 || (s.motion ?? []).length === 0 || !s.lighting);
  add('sub-fields', '子镜头有画面/动作/光线', thin.length === 0, thin.slice(0, 3).map((s) => s.id).join('、'));

  // no-name 只查子镜头的 visual（画面描述）：
  // 视频模型只会照 visual 编脸，prompt 里的「人物设定」「站位设定」写名字是合法引用。
  // 台词是剧情，不算违规（引号内人名不查）。
  const nameHits = [];
  for (const s of segs) {
    for (const x of s.shots ?? []) {
      const visual = String(x.visual ?? '').replace(/「[^」]*」/g, '').replace(/“[^”]*”/g, '');
      for (const n of names) if (visual.includes(n)) nameHits.push(`${x.id} 含「${n}」`);
    }
  }
  add('no-name', '画面描述不出现角色名', nameHits.length === 0, nameHits.slice(0, 3).join('；'));

  // 段提示词必须是摄制单结构：视频约束 / 站位 / 逐镜四件套
  const badStruct = segs.filter((s) => {
    const t = String(s.prompt);
    return !t.includes('[视频约束]') || !t.includes('站位设定')
      || (t.match(/## 第\d+段・镜头 \d+/g) ?? []).length !== (s.shots ?? []).length
      || (t.match(/\*\*防穿帮\*\*/g) ?? []).length < (s.shots ?? []).length;
  });
  add('structure', '段提示词含视频约束/站位/逐镜四件套', badStruct.length === 0, badStruct.slice(0, 3).map((s) => s.id).join('、'));

  /* 上限对齐出图/出片接口的 3000 字截断：写 2600 会在 6 镜段误伤人 */
  const badLen = segs.filter((s) => lineChars(s.prompt) < 120 || lineChars(s.prompt) > 3000);
  const noQuality = segs.filter((s) => !/4K|超清|稳定|无变形|无闪烁/.test(s.prompt));
  add('prompt-len', '段提示词 120–3000 字且带质量约束', badLen.length === 0 && noQuality.length === 0,
    [...badLen.slice(0, 2).map((s) => `${s.id} ${lineChars(s.prompt)}字`), ...noQuality.slice(0, 2).map((s) => `${s.id} 缺质量约束`)].join('；'));

  return gates;
}

/* ---------------- 确定性降级：模型挂了也要有 15 秒段 ---------------- */
/**
 * 一拍一镜 → 每 5 镜（或满 15s）合成一段。台词一句不丢，段/子镜编号合法，
 * 段提示词按时间轴拼出来，保证下游能继续用。
 */
export function deterministicSegments(episode, outline, { ep = 1, cast = null } = {}) {
  const anchors = cast?.characters?.length ? anchorsFromCast(cast) : buildAnchors(outline);
  const castByName = new Map((cast?.characters ?? []).map((c) => [c.name, c.id]));
  const castIdOf = (beat, fallbackId) => {
    const raw = String(beat?.delivery ?? '').replace(/（[^）]*）/g, '').trim().split(/[\s　]+/)[0] ?? '';
    return castByName.get(raw) || fallbackId || '';
  };
  const atomic = [];
  const sceneOf = (si) => si + 1;

  (episode?.scenes ?? []).forEach((sc, si) => {
    let pending = null;
    let reacted = false; // 每场第一句台词后补一个听者反应镜：对白只切说话人，成片就成各说各话
    const flush = () => { if (pending) { atomic.push(pending); pending = null; } };
    for (const b of sc.flow ?? []) {
      if (typeof b?.line === 'string' && b.line.trim()) {
        flush();
        const speaker = castIdOf(b, b.speaker) || '';
        atomic.push({
          sceneIndex: sceneOf(si), sec: clamp(lineSeconds(b.line), 2, SEG_RULE.shotMax),
          size: 'medium-close', move: 'static', visual: `${anchors.get(speaker)?.name ?? '人物'}开口说话`,
          speaker, cast: speaker ? [speaker] : [], line: b.line.trim(), motion: ['口型与台词同步', '轻微头部动作'],
          lighting: sc.lighting ?? '室内柔光', env: sc.name ?? '',
        });
        if (!reacted) {
          reacted = true;
          /* 角色表可能没识别出人（adhoc 剧本 cast 为空），所以优先从本场台词里找对手戏的人 */
          const spkName = String(b?.speaker ?? '').trim();
          const otherName = (sc.flow ?? []).map((x) => String(x?.speaker ?? '').trim())
            .filter((n) => n && n !== spkName)[0]
            || (cast?.characters ?? []).find((c) => c.id !== speaker)?.name || '';
          if (otherName) {
            const otherId = castByName.get(otherName) || '';
            atomic.push({
              sceneIndex: sceneOf(si), sec: 1.8, size: 'close-up', move: 'static',
              coverage: 'reaction', purpose: '接过对手的台词，给情绪一个落点',
              visual: `${otherName}听完这句的反应：视线落定，微表情有一丝变化，不说话`,
              speaker: '', cast: otherId ? [otherId] : [], line: '', motion: ['视线落定', '嘴角或眉梢轻微变化'],
              lighting: sc.lighting ?? '室内柔光', env: sc.name ?? '',
            });
          }
        }
        continue;
      }
      if (typeof b?.action === 'string' && b.action.trim() && !/^【黑屏】|^【钩子字幕】/.test(b.action)) {
        const text = b.action.trim();
        if (pending && (pending.visual + text).length < 48) {
          pending.visual += `，${text}`;
          pending.sec = clamp(pending.sec + 2.5, 1, 6);
        } else {
          flush();
          pending = {
            sceneIndex: sceneOf(si), sec: 2.5, size: 'medium', move: 'static', visual: text,
            speaker: '', cast: [], line: '', motion: ['人物按画面描述推进动作'],
            lighting: sc.lighting ?? '室内柔光', env: sc.name ?? '',
          };
        }
      }
    }
    flush();
  });

  const segments = [];
  let bucket = [];
  let sum = 0;
  const flushSeg = () => {
    if (!bucket.length) return;
    const idx = segments.length + 1;
    /* 兜底镜头也过一遍 normalizeShot：规范字段不会因为「没接模型」就整块缺失 */
    const shots = bucket.map((s, k) => normalizeShot(s, {
      segIndex: idx, k: k + 1, ep, names: castByName, defaultSec: 2.5, sceneIndex: s.sceneIndex,
    }));
    const seg = {
      id: `E${String(ep).padStart(2, '0')}-G${String(idx).padStart(2, '0')}`,
      index: idx,
      sceneIndex: shots[0]?.sceneIndex ?? 1,
      sec: r1(shots.reduce((n, s) => n + s.sec, 0)),
      beat: '',
      env: shots.find((s) => s.env)?.env ?? '',
      lighting: shots.find((s) => s.lighting)?.lighting ?? '',
      cast: [...new Set(shots.flatMap((s) => s.cast))],
      shots,
      refs: { C: [...new Set(shots.flatMap((s) => s.cast))], S: [`S${String(shots[0]?.sceneIndex ?? 1).padStart(2, '0')}`], P: [] },
      prompt: '',
    };
    seg.prompt = renderSegmentPrompt(seg, { anchors, prevSeg: segments.at(-1) ?? null });
    segments.push(seg);
    bucket = [];
    sum = 0;
  };

  for (const a of atomic) {
    // 场景切换必须先收掉上一段：跨场凑时长会让视频模型把两场戏拼进一个镜头
    if (bucket.length && Number(a.sceneIndex) !== Number(bucket[0].sceneIndex)) flushSeg();
    if (bucket.length >= 5 || (sum + a.sec > SEG_SECONDS + 1 && bucket.length >= 2)) flushSeg();
    bucket.push(a);
    sum += a.sec;
  }
  flushSeg();

  /* 单镜碎片段并回同场上一段：2.5 秒一段喂给 15 秒模型，等于白烧一次调用 */
  for (let i = segments.length - 1; i >= 1; i -= 1) {
    const cur = segments[i];
    const prev = segments[i - 1];
    if (cur.shots.length !== 1) continue;
    if (Number(cur.sceneIndex) !== Number(prev.sceneIndex)) continue;
    if (prev.sec + cur.sec > SEG_SECONDS + 2.5) continue;
    prev.shots.push(cur.shots[0]);
    prev.sec = r1(prev.sec + cur.sec);
    /* 并进来以后超过 15.5 秒，就把尾镜压短——宁可少半秒，也别让视频模型把尾巴截掉 */
    if (prev.sec > SEG_SECONDS + 0.5) {
      const last = prev.shots[prev.shots.length - 1];
      last.sec = r1(Math.max(1.2, last.sec - (prev.sec - (SEG_SECONDS + 0.5))));
      prev.sec = r1(prev.shots.reduce((n, s) => n + s.sec, 0));
    }
    prev.cast = [...new Set(prev.shots.flatMap((s) => s.cast))];
    segments.splice(i, 1);
  }

  /* 合并之后段号会跳，统一重排：段 id、镜号、提示词里的「上一段（…）」都跟着改 */
  segments.forEach((seg, i) => {
    seg.index = i + 1;
    seg.id = `E${String(ep).padStart(2, '0')}-G${String(seg.index).padStart(2, '0')}`;
    seg.shots.forEach((s, k) => {
      s.index = k + 1;
      s.id = `${seg.id}-${String(s.index).padStart(2, '0')}`;
    });
    seg.prompt = renderSegmentPrompt(seg, { anchors, prevSeg: segments[i - 1] ?? null });
  });
  return segments;
}

/** 统计：给页面与导出用 */
export function boardStats(segments) {
  const segs = segments ?? [];
  const shots = segs.flatMap((s) => s.shots ?? []);
  return {
    segments: segs.length,
    shots: shots.length,
    seconds: Math.round(segs.reduce((n, s) => n + (Number(s.sec) || 0), 0) * 10) / 10,
    scenes: new Set(segs.map((s) => s.sceneIndex)).size,
  };
}

/** 平铺子镜头（导出 JSON / 下游按镜消费时用） */
export function flattenShots(segments) {
  return (segments ?? []).flatMap((s) => (s.shots ?? []).map((x) => ({ ...x, segId: s.id, segSec: s.sec })));
}
