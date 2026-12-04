import { Router, sendJson, sendBinary } from '../http/router.js';
import { logger } from '../logger.js';
import * as projects from '../repo/projectRepo.js';
import { requireString, requireInt, requireEnum, requireArray, optionalString, conflict, badRequest } from '../errors.js';
import { STYLE_PRESETS, DEFAULT_STYLE_ID, stylePromptSuffix, styleGuardrail } from '../assets/stylePresets.js';
import { PROMPT_TEMPLATES, DESCRIPTION_DIMENSIONS, listTemplates, fillTemplate } from '../assets/promptLibrary.js';
import { FRAMEWORKS, DEFAULT_FRAMEWORK_ID, frameworkSpringPlan, springLabel, CARRY_OVER_MODES } from '../assets/storyFrameworks.js';
import { genreCatalog } from '../assets/genreLibrary.js';
import { VILLAIN_TIERS, RHYTHM_STAGES } from '../assets/storyStructure.js';
import { contentCheck } from '../engine/contentCheck.mjs';
import * as crawlService from '../services/crawlService.js';
import * as analyzeService from '../services/analyzeService.js';
import * as scriptService from '../services/scriptService.js';
import * as scriptGenService from '../services/scriptGenService.js';
import * as evaluateService from '../services/evaluateService.js';
import * as optimizeService from '../services/optimizeService.js';
import * as shotService from '../services/shotService.js';
import * as castService from '../services/castService.js';
import * as assetService from '../services/assetService.js';
import * as lineBookService from '../services/lineBookService.js';
import * as compareService from '../services/compareService.js';
import * as statsService from '../services/statsService.js';
import * as formatService from '../services/formatService.js';
import * as polishService from '../services/polishService.js';
import * as titleService from '../services/titleService.js';
import * as relationsService from '../services/relationsService.js';
import * as deaiService from '../services/deaiService.js';
import * as studio from '../services/novelStudio.js';
import { waitHydrate } from '../cloud/storeSync.js';
import * as settingsRepo from '../repo/settingsRepo.js';
import { normalizeSettings, maskSettings, PRESETS, chatComplete } from '../agent/llmClient.js';
import * as llmClient from '../agent/llmClient.js';
import * as llmUsageRepo from '../repo/llmUsageRepo.js';
import { status as llmModeStatus, complete as llmComplete } from '../agent/llm.js';
import * as exportService from '../services/exportService.js';
import * as imageService from '../services/imageService.js';
import * as indexDb from '../repo/indexDb.js';
import * as schedulerService from '../services/schedulerService.js';
import * as indexService from '../services/indexService.js';

export const api = new Router();

// 控制器只做三件事：解析入参、调服务、格式化响应。业务规则一律在服务层。

/* ---------------- LLM 接入设置（网页里直接配，不改 .env） ---------------- */
api.get('/api/settings', async (req, res) => {
  const saved = settingsRepo.getSettings() ?? {};
  sendJson(res, 200, {
    settings: maskSettings(normalizeSettings({ ...saved })),
    status: llmModeStatus(),
    // baseUrl / model / reasoning 一起下发：切预设时前端直接用，不再在 app.js 里抄一份
    presets: PRESETS.map((p) => ({
      id: p.id, name: p.name, hint: p.hint, baseUrl: p.baseUrl, model: p.model, reasoning: p.reasoning ?? 'auto',
    })),
  });
});

api.put('/api/settings', async (req, res) => {
  const b = req.body ?? {};
  const saved = settingsRepo.getSettings() ?? {};
  // Key 只在「前端真的给了新值」时才覆盖。三种不覆盖的情况，缺一都会把存好的 Key 抹掉：
  //   ① body 里压根没带这个字段（只改推理等级这类请求）
  //   ② 带的是掩码（前端回填后没改动）
  //   ③ 带的是空串（用户清框想删除时才算，但这里保守起见也留原值——真要清请显式给 '-'）
  // 老写法 `String(b.apiKey ?? '')` 把 ① 和 ③ 都当成「改成空」，一次只发部分字段的
  // 保存请求就会静默清空 Key，而且界面上看不出来，直到调用时才报 401。
  const hasIncomingKey = b.apiKey !== undefined && b.apiKey !== null;
  const incomingKey = hasIncomingKey ? String(b.apiKey).trim() : '';
  // 显式清空：传 '-' 才真的把 Key 置空。
  // 上面注释一直这么写，但实现里没有——'-' 会被当成字面量 Key 存下来，
  // 于是用户永远删不掉已保存的 Key。这里补上，让注释与行为一致。
  const explicitClear = incomingKey === '-';
  const apiKey = explicitClear
    ? ''
    : ((!hasIncomingKey || incomingKey === '' || incomingKey.includes('*'))
      ? (saved.apiKey ?? '')
      : incomingKey);
  const merged = normalizeSettings({
    ...saved,
    ...b,
    apiKey,
    enabled: b.enabled !== undefined ? Boolean(b.enabled) : saved.enabled,
  });
  settingsRepo.saveSettings(merged);
  logger.info('settings.updated', { preset: merged.preset, model: merged.model, enabled: merged.enabled });
  sendJson(res, 200, {
    settings: maskSettings(merged),
    status: llmModeStatus(),
    message: merged.enabled ? '已接入：生成与续写将调用该模型' : '已保存；未启用时走本地引擎',
  });
});

// 抹除本机保存的 LLM 配置（「离开即抹除」）
api.delete('/api/settings', async (req, res) => {
  const had = settingsRepo.clearSettings();
  logger.info('settings.cleared', { had });
  sendJson(res, 200, {
    ok: true,
    cleared: had,
    message: had
      ? '已抹除本机保存的 API 配置（Key 与 Base URL 均已删除）'
      : '本机没有保存过 API 配置',
  });
});

// 测试连接：用当前保存的配置发一个最小请求
api.post('/api/settings/test', async (req, res) => {
  const saved = settingsRepo.getSettings() ?? {};
  const body = req.body ?? {};
  // 空 key 也要回退到已保存的：早先这里 body.apiKey ?? '' 把保存过的 key 覆盖成空串，
  // 于是「设置里明明有 key，测试连接却报还没有填」——合并方向应该是「缺字段才用存的」
  const incomingKey = String(body.apiKey ?? '');
  const cfg = normalizeSettings({
    ...saved,
    ...body,
    apiKey: incomingKey && !incomingKey.includes('*') ? incomingKey : (saved.apiKey ?? ''),
  });
  if (!cfg.apiKey) throw badRequest('还没有填 API Key');
  if (!cfg.baseUrl) throw badRequest('还没有填 Base URL');
  const t0 = Date.now();
  const { text, model } = await chatComplete(cfg, [{ role: 'user', content: '回复两个字：正常' }]);
  sendJson(res, 200, { ok: true, ms: Date.now() - t0, model, sample: text.slice(0, 40) });
});

/* ---------------- 模型用量与可用模型 ----------------
   用量只记元数据（时间/任务/模型/耗时/token/成败），不记 prompt 与返回正文。
   注意：/api/settings/test 故意不记——「测试连接」不该混进生成用量里。 */
api.get('/api/llm/usage', (req, res) => sendJson(res, 200, llmUsageRepo.summary()));

api.post('/api/llm/usage/reset', (req, res) => {
  llmUsageRepo.reset();
  logger.info('llm.usage.reset');
  sendJson(res, 200, { ok: true, message: '用量已清零' });
});

// 拉可用模型列表：能拉到就给下拉，拉不到前端继续允许手填
api.post('/api/llm/models', async (req, res) => {
  const b = req.body ?? {};
  const saved = settingsRepo.getSettings() ?? {};
  const cfg = normalizeSettings({
    ...saved,
    ...b,
    apiKey: String(b.apiKey ?? '').includes('*') ? (saved.apiKey ?? '') : String(b.apiKey ?? saved.apiKey ?? ''),
  });
  if (!cfg.baseUrl) throw badRequest('还没有填 Base URL');
  const items = await llmClient.listModels(cfg);
  sendJson(res, 200, { items, total: items.length });
});

/* ---------------- 元信息 ---------------- */
api.get('/api/health', async (req, res) => {
  sendJson(res, 200, { ok: true, uptime: Math.round(process.uptime()), env: req.app.config.env });
});

api.get('/api/meta', async (req, res) => {
  const llm = llmModeStatus();
  sendJson(res, 200, {
    styles: STYLE_PRESETS.map((s) => ({ id: s.id, label: s.label, group: s.group, prompt: s.prompt })),
    stages: projects.STAGES.map((id) => ({ id, label: projects.STAGE_LABELS[id] })),
    // modes 是既有形状，保留；llm 这层给前端报「接入的是哪个模型」
    modes: { llm: llm.mode, crawl: req.app.config.crawl.useMock ? 'mock' : 'live' },
    llm: { mode: llm.mode, model: llm.model, baseUrl: llm.baseUrl },
    gates: { outline: 14, script: 10 },
    formats: formatService.FORMATS,
    // 短剧框架：界面上的选择器直接用这张表渲染，别再在前端抄一份
    frameworks: FRAMEWORKS.map((f) => ({ id: f.id, label: f.label, hint: f.hint })),
    defaultFramework: DEFAULT_FRAMEWORK_ID,
    // 题材公式卡（genreFormulas）随剧本生成功能框一并下线：它只在生成页上显示
    // 「这一类题材怎么分段」，前端卡片已删，这里不再下发。
    // 题材库：32 个题材 + 大类/频道/时代/篇幅/爽点维度。前端选择器直接用这张表渲染，
    // 别在前端再抄一份中文字符串（抄了就会两边不一致）
    genres: genreCatalog(),
    // 结构维度：反派分层与节奏分段的名字，前端别自己抄一份
    structure: {
      villainTiers: VILLAIN_TIERS.map((t) => ({ id: t.id, label: t.label, role: t.role })),
      rhythmStages: RHYTHM_STAGES.map((s) => ({ id: s.id, label: s.label, task: s.task })),
    },
    templates: PROMPT_TEMPLATES.map((t) => ({ id: t.id, name: t.name, target: t.target, description: t.description, variables: t.variables })),
  });
});

/* ---------------- 资产：画风与提示词库 ---------------- */
api.get('/api/styles', async (req, res) => {
  sendJson(res, 200, { items: STYLE_PRESETS });
});

api.get('/api/styles/:id/inject', async (req, res) => {
  const id = requireString(req.params.id, 'id', { max: 40 });
  sendJson(res, 200, { suffix: stylePromptSuffix(id), guardrail: styleGuardrail(id) });
});

api.get('/api/templates', async (req, res) => {
  const target = optionalString(req.query.target, 'target', { max: 20 });
  sendJson(res, 200, { items: listTemplates(target), dimensions: DESCRIPTION_DIMENSIONS });
});

api.post('/api/templates/:id/fill', async (req, res) => {
  const id = requireString(req.params.id, 'id', { max: 60 });
  sendJson(res, 200, { text: fillTemplate(id, req.body?.vars ?? {}) });
});

/* ---------------- 功能一：抓取爆款短剧集合 ---------------- */
api.get('/api/hot', async (req, res) => {
  const limit = requireInt(req.query.limit ?? 12, 'limit', { min: 1, max: 100, fallback: 12 });
  const genre = optionalString(req.query.genre, 'genre', { max: 40 }) ?? '';
  const hot = await crawlService.fetchHot({ limit, genre, refresh: req.query.refresh === '1' });
  sendJson(res, 200, { ...hot, analysis: analyzeService.analyzeHot(hot) });
});

// 独立使用：直接提交榜单数据做结构分析，不必先建项目
api.post('/api/hot/analyze', async (req, res) => {
  const hot = req.body?.hot ?? req.body;
  if (!hot || !Array.isArray(hot.items)) throw badRequest('需要 { items: [...] }');
  sendJson(res, 200, analyzeService.analyzeHot(hot));
});

// 独立使用：粘贴一段爆款剧本/简介，按行拆成钩子/爽点/情绪节拍表
api.post('/api/split', async (req, res) => {
  // 必须 ?? ''：optionalString 在字段缺失时返回 undefined（它的 fallback 选项不生效），
  // 直接 .trim() 会抛 TypeError，被 errorHandler 兜成 500——缺一个可选字段不该是服务器错误
  const text = optionalString(req.body?.text, 'text', { max: 20000 }) ?? '';
  if (!text.trim()) throw badRequest('需要 { text }，且不能为空');
  sendJson(res, 200, analyzeService.analyzeText(text));
});

/* ---------------- 功能二：AI 剧本生成（都市涅槃标准稿 · 三段式） ----------------
 * 2026-10-17 重建：早先的 /api/generate 整体下线过（git 8e39427），这次按开源项目
 * 的方法论重来——honolulu0/llm-script-factory（MIT）的六阶段流水线裁成三段，
 * zenstory-ai/drama-skills（MIT）的可拍摄性原则；格式契约见 src/assets/scriptSpec.js。
 *
 * 流程（每一步的产物都先返回给前端展示，用户确认了才走下一步）：
 *   story    → 梗概 + 人物小传
 *   outline  → 分集大纲（10 集一批，带前情串联；过大纲 14 门）
 *   episode  → 单集都市涅槃格式正文（过剧本 10 门，不过带诊断重修一轮）
 *   assemble → 整稿契影 + 大纲门/剧本门双体检，可直接存项目或送去评估
 */
api.post('/api/script-gen/story', async (req, res) => {
  const b = req.body ?? {};
  const story = await scriptGenService.generateStory({
    concept: requireString(b.concept, 'concept', { max: 2000 }),
    // genreId 是正路；genre 留着兼容老调用（只传中文题材名）
    genreId: optionalString(b.genreId, 'genreId', { max: 60 }),
    genre: optionalString(b.genre, 'genre', { max: 40 }),
    episodes: requireInt(b.episodes ?? 40, 'episodes', { min: 1, max: 100 }),
    variant: b.variant && typeof b.variant === 'object' ? b.variant : undefined,
    variantSeed: b.variantSeed === undefined ? undefined : requireInt(b.variantSeed, 'variantSeed', { min: 0 }),
    avoid: await recentAvoid(),
  });
  sendJson(res, 200, { story });
});

/**
 * 撞名黑名单：把最近几部作品的剧名与主角名收起来。
 * 服务端自己收，不靠前端传——换浏览器、清 localStorage 之后照样不会撞。
 */
async function recentAvoid(limit = 6) {
  try {
    const items = (await projects.listProjects()).slice(-limit).reverse();
    const out = [];
    for (const it of items) {
      if (it.missing) continue;
      let p;
      try { p = projects.getProject(it.id); } catch { continue; }
      const o = p?.stages?.outline?.data ?? p?.stages?.script?.data;
      if (o?.title) out.push(`《${o.title}》`);
      const names = (o?.characters ?? []).slice(0, 3).map((c) => c?.name).filter(Boolean);
      if (names.length) out.push(names.join('、'));
    }
    return out;
  } catch { return []; }
}

api.post('/api/script-gen/outline', async (req, res) => {
  const b = req.body ?? {};
  if (!b.story || typeof b.story !== 'object') throw badRequest('需要 story（先用 /api/script-gen/story 生成）');
  const outline = await scriptGenService.generateOutline({
    story: b.story,
    from: b.from ? requireInt(b.from, 'from', { min: 1 }) : 1,
    to: b.to ? requireInt(b.to, 'to', { min: 1 }) : undefined,
  });
  sendJson(res, 200, { outline });
});

api.post('/api/script-gen/episode', async (req, res) => {
  const b = req.body ?? {};
  if (!b.story || typeof b.story !== 'object') throw badRequest('需要 story');
  if (!b.outline || typeof b.outline !== 'object') throw badRequest('需要 outline（先用 /api/script-gen/outline 生成分集大纲）');
  const r = await scriptGenService.generateEpisode({
    story: b.story,
    outline: b.outline,
    ep: requireInt(b.ep, 'ep', { min: 1, max: 200 }),
    prevEnding: optionalString(b.prevEnding, 'prevEnding', { max: 500 }) ?? '',
  });
  sendJson(res, 200, r);
});

api.post('/api/script-gen/assemble', async (req, res) => {
  const b = req.body ?? {};
  if (!b.story || typeof b.story !== 'object') throw badRequest('需要 story');
  if (!b.outline || typeof b.outline !== 'object') throw badRequest('需要 outline');
  if (!Array.isArray(b.texts) || !b.texts.length) throw badRequest('需要 texts（逐集生成的正文数组）');
  const r = await scriptGenService.assemble({ story: b.story, outline: b.outline, texts: b.texts });
  sendJson(res, 200, r);
});

/* ---------------- 功能三：AI 剧本评估 ----------------
   两层：确定性 24 门（可复现）+ 大模型评审（懂戏），按 6:4 加权。
   模型层失败不阻断，响应里带 judgeError 说明原因。 */
api.post('/api/evaluate', async (req, res) => {
  const b = req.body ?? {};
  const { script, outline } = await resolveScript(b);
  const report = await evaluateService.evaluateWithLLM(script, outline);
  if (b.projectId) {
    await projects.setStage(b.projectId, 'evaluate', report, 'draft', `${report.score} 分`);
  }
  sendJson(res, 200, report);
});

/* ---------------- 内容体检：结构与时长之外的那一半 ----------------
   现有 14+10+18 道门管「形状」，这个接口管「内容」：
   节奏定位 / 网文腔 / 水词 / 环境预算 / 集间承接。
   刻意做成**独立接口、只报告不拦截**——不动任何现有质量门的判定。 */
api.post('/api/checkup', async (req, res) => {
  const b = req.body ?? {};
  const { script, outline } = await resolveScript(b);
  const report = contentCheck(script);
  // 附上每集的节奏定位，前端直接可读（模型没给就用框架兜底，保证有得看）
  const framework = outline?.framework ?? b.framework ?? DEFAULT_FRAMEWORK_ID;
  const plan = frameworkSpringPlan(framework, (script.episodes ?? []).length || (outline?.episodes ?? []).length || 1);
  report.episodes = (script.episodes ?? []).map((e, i) => ({
    ep: e.ep ?? i + 1,
    spring: ['press', 'release', 'both'].includes(e.spring) ? e.spring : plan[i],
    springLabel: springLabel(e.spring ?? plan[i]),
    declared: ['press', 'release', 'both'].includes(e.spring),
    carryFrom: e.carryFrom ?? '',
  }));
  if (b.projectId) {
    await projects.setStage(b.projectId, 'checkup', report, 'draft', `${report.score} 分`);
  }
  sendJson(res, 200, report);
});

api.get('/api/carry-over-modes', (req, res) => sendJson(res, 200, { items: CARRY_OVER_MODES }));

/* ---------------- 功能四：AI 剧本优化 ----------------
   两刀：确定性预修（机器改一定对的部分）+ 逐集模型精修（带门禁重修）。
   limit 控制这一次最多重写几集——逐集调用是花钱的，默认按「最烂的 8 集」修。 */
api.post('/api/optimize', async (req, res) => {
  const b = req.body ?? {};
  const { script, outline } = await resolveScript(b);
  const r = await optimizeService.optimizeWithLLM({ script, outline, limit: b.limit });
  const payload = {
    mode: r.mode,
    before: pick(r.before),
    after: pick(r.after),
    script: r.script,
    changed: r.changed,
    rewritten: r.rewritten,
    targets: r.targets,
    skipped: r.skipped,
    note: r.note,
    advice: r.advice,
    llm: r.llm,
  };
  if (b.projectId) {
    const ok = r.rewritten.filter((x) => x.ok).length;
    await projects.setStage(b.projectId, 'script', r.script, 'draft', `重写 ${ok} 集 / 修 ${r.changed} 处`);
    await projects.setStage(b.projectId, 'evaluate', r.after, 'draft', `${r.after.score} 分`);
  }
  sendJson(res, 200, payload);
});

const pick = (r) => ({ score: r.score, passed: r.passed, total: r.total, dimensions: r.dimensions, problems: r.problems });

/* ---------------- 角色识别（确定性，不调模型） ----------------
   从剧本契约里抽出所有登场角色：名字、身份、别名、出场集/场、台词数、是否未命名。 */
api.post('/api/cast/analyze', async (req, res) => {
  const b = req.body ?? {};
  const { script, outline } = await resolveScript(b);
  const cast = castService.analyzeCast(script, outline);
  sendJson(res, 200, { ...cast, block: castService.castPromptBlock(cast) });
});

/* ---------------- 功能五：分镜拆分（剧本 → 镜头表，调模型） ----------------
   一集一次调用：输入本集正文 + 大纲 + 人物编号；输出镜头表（含每镜提示词）。
   结构由 engine/shots.mjs 的 10 道门确定性校验，不过门带诊断重修一轮；
   模型不可用时降级到规则切镜（台词不丢），响应里 degraded 标出来。 */
api.post('/api/shots/split', async (req, res) => {
  const b = req.body ?? {};
  const { script, outline } = await resolveScript(b);
  const ep = Math.max(1, Number(b.ep) || 1);
  const r = await shotService.splitEpisode({
    script, outline, ep,
    styleId: optionalString(b.styleId, 'styleId', { max: 40 }) ?? null,
    aspect: b.aspect === '16:9' ? '16:9' : '9:16',
  });
  if (b.projectId) {
    await projects.setStage(b.projectId, 'storyboard', r, 'draft', `第 ${ep} 集 · ${r.stats.shots} 镜${r.passed ? '' : ' · 有门未过'}`);
  }
  sendJson(res, 200, r);
});

/* 导出：只格式化已有结果，不再调模型（导出不该再花一次钱） */
api.post('/api/shots/export', async (req, res) => {
  const b = req.body ?? {};
  if (!Array.isArray(b.segments) || !b.segments.length) throw badRequest('需要 segments（拆分结果）');
  const format = requireEnum(b.format ?? 'md', 'format', ['md', 'json'], { fallback: 'md' });
  const ep = Math.max(1, Number(b.ep) || 1);
  const text = format === 'json'
    ? shotService.boardJson({ ep, segments: b.segments, styleId: b.styleId, aspect: b.aspect })
    : shotService.boardMarkdown({ ep, segments: b.segments, styleId: b.styleId });
  sendJson(res, 200, { format, text, total: b.segments.length, shots: b.segments.reduce((n, s) => n + (s.shots?.length ?? 0), 0) });
});

/* ---------------- 附加功能：资产中心 / 台词本 / 续写 / 导出 ---------------- */
api.post('/api/assets', async (req, res) => {
  const b = req.body ?? {};
  const { script, outline } = await resolveScript(b);
  if (!outline) throw badRequest('资产中心需要 outline（角色与场景来自大纲）');
  sendJson(res, 200, assetService.buildAssets(outline, script, { styleId: b.visualStyle ?? DEFAULT_STYLE_ID }));
});

api.post('/api/linebook', async (req, res) => {
  const b = req.body ?? {};
  const { script, outline } = await resolveScript(b);
  const book = lineBookService.buildLineBook(script, outline, b.cast ?? null);
  sendJson(res, 200, {
    ...book,
    formats: {
      csv: b.includeCsv ? lineBookService.toCsv(book) : undefined,
      performers: b.includeCsv ? lineBookService.toPerformerScript(book) : undefined,
    },
  });
});

// /api/continue（剧本续写）随剧本生成功能框一并下线。

api.post('/api/export', async (req, res) => {
  const b = req.body ?? {};
  const { script, outline } = await resolveScript(b);
  const format = requireEnum(b.format ?? 'markdown', 'format', ['markdown', 'csv', 'performers'], { fallback: 'markdown' });
  if (format === 'markdown') {
    sendJson(res, 200, { format, text: scriptService.toMarkdown(script, outline) });
    return;
  }
  const book = lineBookService.buildLineBook(script, outline, b.cast ?? null);
  sendJson(res, 200, {
    format,
    text: format === 'csv' ? lineBookService.toCsv(book) : lineBookService.toPerformerScript(book),
  });
});

/* ---------------- 附加功能：对标 / 统计 / 格式 / 润色 / 标题 / 关系 ---------------- */
// 对标分析：自家剧本 vs 爆款榜单（可带 hot 或先用 /api/hot 抓一份）
api.post('/api/compare', async (req, res) => {
  const b = req.body ?? {};
  const { script, outline } = await resolveScript(b);
  let hot = b.hot ?? null;
  if (!hot?.items?.length) hot = await crawlService.fetchHot({ limit: 12, refresh: false });
  sendJson(res, 200, compareService.compareWithHot(script, hot));
});

// 统计报表
api.post('/api/stats', async (req, res) => {
  const b = req.body ?? {};
  const { script, outline } = await resolveScript(b);
  sendJson(res, 200, statsService.buildStats(script, outline));
});

// 格式转换
api.post('/api/format', async (req, res) => {
  const b = req.body ?? {};
  const { script, outline } = await resolveScript(b);
  const format = requireEnum(b.format ?? 'short-drama', 'format', formatService.FORMATS.map((f) => f.id), { fallback: 'short-drama' });
  const text = formatService.convertFormat(script, outline, format);
  sendJson(res, 200, { format, text, ext: formatService.FORMATS.find((f) => f.id === format)?.ext ?? 'txt' });
});

// 台词润色：单句或批量（数组）
api.post('/api/polish', async (req, res) => {
  const b = req.body ?? {};
  const lines = Array.isArray(b.lines) ? b.lines : (typeof b.line === 'string' ? [b.line] : null);
  if (!lines) throw badRequest('需要 { line } 或 { lines: [] }');
  const single = !Array.isArray(b.lines);
  const items = lines.map((l) => polishService.polishLine(typeof l === 'string' ? l : l.text ?? l.line ?? ''));
  sendJson(res, 200, single ? items[0] : { items, changed: items.filter((x) => x.changes.length).length, total: items.length });
});

// 去 AI 味：扫描是纯本地的，改写才调模型
// 拆成两个端点，是因为「先看看我这稿有几分」不该花钱——
// 合成一个端点的话，用户每次只想扫一眼都得走一次模型调用。
api.post('/api/deai/scan', (req, res) => {
  const b = req.body ?? {};
  const text = requireString(b.text, 'text', { min: 10, max: 60000 });
  sendJson(res, 200, deaiService.scan(text, { maxScore: b.maxScore }));
});

api.post('/api/deai/rewrite', async (req, res) => {
  const b = req.body ?? {};
  const text = requireString(b.text, 'text', { min: 30, max: 60000 });
  const target = requireInt(b.target ?? deaiService.LIMITS.defaultTarget, 'target', { min: 10, max: 80, fallback: 40 });
  const rounds = requireInt(b.rounds ?? deaiService.LIMITS.maxRounds, 'rounds', { min: 1, max: 2, fallback: 2 });
  sendJson(res, 200, await deaiService.rewrite({ text, target, rounds }));
});

api.get('/api/deai/rules', (req, res) => sendJson(res, 200, deaiService.rules()));

// 爆款标题生成
api.post('/api/titles', async (req, res) => {
  const b = req.body ?? {};
  sendJson(res, 200, titleService.generateTitles({
    genre: optionalString(b.genre, 'genre', { max: 40 }) ?? '女频逆袭',
    keyword: optionalString(b.keyword, 'keyword', { max: 20 }) ?? '',
    hook: optionalString(b.hook, 'hook', { max: 100 }) ?? '',
    count: requireInt(b.count ?? 12, 'count', { min: 4, max: 40, fallback: 12 }),
  }));
});

// 人物关系图
api.post('/api/relations', async (req, res) => {
  const b = req.body ?? {};
  const { script, outline } = await resolveScript(b);
  sendJson(res, 200, relationsService.buildRelations(script, outline));
});


/* ---------------- 小说写作台（书 / 章节 / 续写 / 导出） ----------------
 * 照墨笔的模型：书是手稿，章节是正文单元；模型只在「续写/起草」时才介入。 */
api.get('/api/novels', async (req, res) => {
  await waitHydrate();            // 回灌没完就最多等 3 秒，避免首屏看到空列表
  sendJson(res, 200, { items: studio.listBooks() });
});

api.post('/api/novels', async (req, res) => {
  const b = req.body ?? {};
  sendJson(res, 201, await studio.createBook({
    title: requireString(b.title, 'title', { min: 1, max: 40 }),
    track: optionalString(b.track, 'track', { max: 20 }) ?? '',
    genre: optionalString(b.genre, 'genre', { max: 40 }) ?? '',
    audience: optionalString(b.audience, 'audience', { max: 20 }) ?? '',
    premise: optionalString(b.premise, 'premise', { max: 300 }) ?? '',
    targetWords: requireInt(b.targetWords ?? 200000, 'targetWords', { min: 1000, max: 3000000, fallback: 200000 }),
  }));
});

api.get('/api/novels/presets', (req, res) => sendJson(res, 200, { items: studio.AI_PRESETS }));

api.get('/api/novels/:id', (req, res) => sendJson(res, 200, studio.detail(req.params.id)));

api.patch('/api/novels/:id', async (req, res) => {
  const b = req.body ?? {};
  const patch = { ...b };
  if (b.title !== undefined) patch.title = requireString(b.title, 'title', { min: 1, max: 40 });
  sendJson(res, 200, await studio.updateBook(req.params.id, patch));
});

api.delete('/api/novels/:id', async (req, res) => {
  await studio.removeBook(req.params.id);
  sendJson(res, 200, { ok: true });
});

api.post('/api/novels/:id/chapters', async (req, res) => {
  const b = req.body ?? {};
  sendJson(res, 201, await studio.addChapter(req.params.id, {
    title: optionalString(b.title, 'title', { max: 60 }) ?? '',
    text: optionalString(b.text, 'text', { max: 100000 }) ?? '',
  }));
});

api.put('/api/novels/:id/chapters/:cid', async (req, res) => {
  const b = req.body ?? {};
  sendJson(res, 200, await studio.saveChapter(req.params.id, req.params.cid, {
    title: b.title === undefined ? undefined : (optionalString(b.title, 'title', { max: 60 }) ?? ''),
    text: b.text === undefined ? undefined : (optionalString(b.text, 'text', { max: 200000 }) ?? ''),
  }));
});

api.delete('/api/novels/:id/chapters/:cid', async (req, res) => {
  sendJson(res, 200, await studio.deleteChapter(req.params.id, req.params.cid));
});

api.post('/api/novels/:id/chapters/:cid/compose', async (req, res) => {
  const b = req.body ?? {};
  sendJson(res, 200, await studio.composeChapter(req.params.id, req.params.cid, {
    mode: b.mode === 'draft' ? 'draft' : 'continue',
    words: b.words === undefined ? 1200 : requireInt(b.words, 'words', { min: 200, max: 8000, fallback: 1200 }),
    instruction: optionalString(b.instruction, 'instruction', { max: 500 }) ?? '',
    preset: optionalString(b.preset, 'preset', { max: 20 }) ?? '',
    ctx: b.ctx === undefined ? 1 : requireInt(b.ctx, 'ctx', { min: 0, max: 5, fallback: 1 }),
    chars: requireArray(b.chars ?? [], 'chars', { max: 12 }).map((x) => String(x)),
  }));
});

api.post('/api/novels/:id/chapters/:cid/title', async (req, res) =>
  sendJson(res, 200, await studio.suggestTitle(req.params.id, req.params.cid)));

api.post('/api/novels/:id/auto-titles', async (req, res) =>
  sendJson(res, 200, await studio.autoTitles(req.params.id)));

api.post('/api/novels/:id/chapters/:cid/tidy', async (req, res) =>
  sendJson(res, 200, await studio.tidyChapter(req.params.id, req.params.cid)));

api.post('/api/novels/:id/chapters/:cid/restore', async (req, res) => {
  const ts = requireInt((req.body ?? {}).ts, 'ts', { min: 1, max: Number.MAX_SAFE_INTEGER });
  sendJson(res, 200, await studio.restoreChapter(req.params.id, req.params.cid, ts));
});

api.get('/api/novels/:id/chapters/:cid/scan', (req, res) =>
  sendJson(res, 200, studio.scanChapter(req.params.id, req.params.cid)));

api.get('/api/novels/:id/export', (req, res) => sendJson(res, 200, studio.exportBook(req.params.id)));

/* ---------------- 项目（用于保存与串联，非必需） ---------------- */
api.get('/api/projects', async (req, res) => {
  await waitHydrate();            // 同上：回灌未完成时最多等 3 秒
  sendJson(res, 200, { items: await projects.listProjects() });
});

api.post('/api/projects', async (req, res) => {
  const b = req.body ?? {};
  const p = await projects.createProject({
    name: requireString(b.name, 'name', { max: 120 }),
    source: optionalString(b.source, 'source', { max: 20000 }) ?? '',
    genre: optionalString(b.genre, 'genre', { max: 40 }) ?? '女频逆袭',
    visualStyle: requireEnum(b.visualStyle ?? DEFAULT_STYLE_ID, 'visualStyle', STYLE_PRESETS.map((s) => s.id), { fallback: DEFAULT_STYLE_ID }),
    episodes: requireInt(b.episodes ?? 3, 'episodes', { min: 1, max: 60 }),
    minutesPerEpisode: requireInt(b.minutesPerEpisode ?? 2, 'minutesPerEpisode', { min: 1, max: 30 }),
  });
  sendJson(res, 201, projects.summary(p));
});

api.get('/api/projects/:id', async (req, res) => {
  sendJson(res, 200, projects.getProject(req.params.id));
});

api.delete('/api/projects/:id', async (req, res) => {
  await projects.deleteProject(req.params.id);
  sendJson(res, 200, { ok: true });
});

api.post('/api/projects/:id/crawl', async (req, res) => {
  const p = projects.getProject(req.params.id);
  const b = req.body ?? {};
  const hot = await crawlService.fetchHot({
    limit: requireInt(b.limit ?? 12, 'limit', { min: 1, max: 100, fallback: 12 }),
    genre: b.genre ?? p.genre,
    refresh: b.refresh === true,
  });
  const updated = await projects.setStage(p.id, 'crawl', {
    items: hot.items, analysis: analyzeService.analyzeHot(hot), fetchedAt: hot.fetchedAt,
  }, 'draft', `抓到 ${hot.items.length} 条`);
  sendJson(res, 200, projects.summary(updated));
});

/* 把外部剧本存进项目。剧本生成下线后，这是项目拿到剧本的唯一入口——
   之前是 /api/generate 顺手写回 stage，现在由调用方显式存一次。
   没有它，「新建项目 → 打开 → 跑任何一步」都会卡在「这个项目还没有剧本」上。 */
api.post('/api/projects/:id/script', async (req, res) => {
  const p = projects.getProject(req.params.id);
  const b = req.body ?? {};
  const script = b.script ?? (Array.isArray(b.episodes) ? { source: 'adhoc', episodes: b.episodes } : null);
  if (!script || !Array.isArray(script.episodes) || !script.episodes.length) {
    throw badRequest('需要 { script: { episodes: [...] } }，且至少 1 集');
  }
  if (b.outline && typeof b.outline === 'object') {
    await projects.setStage(p.id, 'outline', b.outline, 'draft', '载入的大纲');
  }
  const updated = await projects.setStage(p.id, 'script', script, 'draft', `${script.episodes.length} 集`);
  sendJson(res, 200, projects.summary(updated));
});

api.get('/api/projects/:id/report', async (req, res) => {
  const p = projects.getProject(req.params.id);
  const script = p.stages?.script?.data;
  if (!script) throw conflict('这个项目还没有剧本：先在「剧本创作 → 格式转换」载入一份');
  const html = scriptService.renderScriptReport(script, p.stages?.outline?.data ?? null);
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': Buffer.byteLength(html) });
  res.end(html);
});

/* ---------------- 内部工具 ---------------- */
async function resolveScript(b) {
  if (b.projectId) {
    const p = projects.getProject(b.projectId);
    const script = p.stages?.script?.data;
    if (!script) throw conflict('这个项目还没有剧本：先在「剧本创作 → 格式转换」载入一份，或直接提交 script');
    return { script, outline: p.stages?.outline?.data ?? null };
  }
  let script = b.script ?? null;
  if (!script && Array.isArray(b.episodes)) script = { source: 'adhoc', episodes: b.episodes };
  if (!script || !Array.isArray(script.episodes)) throw badRequest('缺少 script.episodes，或未提供 projectId');
  return { script, outline: b.outline ?? null };
}

/* =====================================================================
 * 扩展能力：文档导出 / 批量打包 / 图片处理 / SQLite 索引 / 定时任务 / SDK 通道
 * 全部为新增端点，不改动既有业务链路；出参要么是 JSON 摘要，要么是二进制下载。
 * ===================================================================== */

const today = () => new Date().toISOString().slice(0, 10);

function safeFilename(s) {
  return String(s || '未命名').replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 80) || '未命名';
}

/** 从 exportBook 的 filename 反推书名（去掉日期与 .md 后缀）。 */
function titleFromExportFilename(filename) {
  return String(filename || '').replace(/-\d{4}-\d{2}-\d{2}\.md$/i, '').trim() || '未命名';
}

/** 把项目里的剧本转成 markdown，供 docx/pdf/zip 共用。 */
function projectToMarkdown(id) {
  const p = projects.getProject(id);
  const script = p.stages?.script?.data;
  if (!script) throw conflict('这个项目还没有剧本：先在「剧本创作 → 格式转换」载入一份');
  const outline = p.stages?.outline?.data ?? null;
  const md = scriptService.toMarkdown(script, outline);
  return { project: p, markdown: String(md ?? '') };
}

/* ---------------- 1. 文档导出：小说 Word / PDF ---------------- */

api.get('/api/novels/:id/export/docx', async (req, res) => {
  const book = studio.exportBook(req.params.id);
  const title = titleFromExportFilename(book.filename);
  const buffer = await exportService.markdownToDocx({
    title, markdown: book.text, subtitle: `${book.chapters} 章 · 约 ${book.words} 字`,
  });
  const filename = `${safeFilename(title)}-${today()}.docx`;
  indexDb.recordExport({ kind: 'novel-docx', target: req.params.id, filename, bytes: buffer.length });
  sendBinary(res, 200, buffer, {
    contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', filename,
  });
});

api.get('/api/novels/:id/export/pdf', async (req, res) => {
  const book = studio.exportBook(req.params.id);
  const title = titleFromExportFilename(book.filename);
  const { buffer, fontEmbedded } = await exportService.markdownToPdf({
    title, markdown: book.text, subtitle: `${book.chapters} 章 · 约 ${book.words} 字`,
  });
  const filename = `${safeFilename(title)}-${today()}.pdf`;
  indexDb.recordExport({ kind: 'novel-pdf', target: req.params.id, filename, bytes: buffer.length });
  res.setHeader('x-font-embedded', fontEmbedded ? '1' : '0');
  sendBinary(res, 200, buffer, { contentType: 'application/pdf', filename });
});

/* ---------------- 2. 文档导出：项目剧本 Word / PDF / ZIP ---------------- */

api.get('/api/projects/:id/export/docx', async (req, res) => {
  const { project, markdown } = projectToMarkdown(req.params.id);
  const buffer = await exportService.markdownToDocx({
    title: project.name, markdown, subtitle: `${project.genre || '剧本'} · ${project.episodes || ''} 集`,
  });
  const filename = `${safeFilename(project.name)}-${today()}.docx`;
  indexDb.recordExport({ kind: 'project-docx', target: req.params.id, filename, bytes: buffer.length });
  sendBinary(res, 200, buffer, {
    contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', filename,
  });
});

api.get('/api/projects/:id/export/pdf', async (req, res) => {
  const { project, markdown } = projectToMarkdown(req.params.id);
  const { buffer, fontEmbedded } = await exportService.markdownToPdf({
    title: project.name, markdown, subtitle: `${project.genre || '剧本'} · ${project.episodes || ''} 集`,
  });
  const filename = `${safeFilename(project.name)}-${today()}.pdf`;
  indexDb.recordExport({ kind: 'project-pdf', target: req.params.id, filename, bytes: buffer.length });
  res.setHeader('x-font-embedded', fontEmbedded ? '1' : '0');
  sendBinary(res, 200, buffer, { contentType: 'application/pdf', filename });
});

/** 项目打包：剧本 md/docx/pdf + 大纲与各阶段原始 JSON，一并塞进 zip。 */
api.get('/api/projects/:id/export/zip', async (req, res) => {
  const { project, markdown } = projectToMarkdown(req.params.id);
  const base = safeFilename(project.name);
  const files = [
    { name: `${base}/剧本.md`, content: markdown },
    { name: `${base}/剧本.docx`, content: await exportService.markdownToDocx({ title: project.name, markdown }) },
    { name: `${base}/项目.json`, content: JSON.stringify(project, null, 2) },
  ];
  const outline = project.stages?.outline?.data;
  if (outline) files.push({ name: `${base}/大纲.json`, content: JSON.stringify(outline, null, 2) });
  const evaluate = project.stages?.evaluate?.data;
  if (evaluate) files.push({ name: `${base}/评估.json`, content: JSON.stringify(evaluate, null, 2) });
  const zip = await exportService.buildZip(files, { comment: `Miku 项目导出：${project.name} @ ${new Date().toISOString()}` });
  const filename = `${base}-${today()}.zip`;
  indexDb.recordExport({ kind: 'project-zip', target: req.params.id, filename, bytes: zip.length });
  sendBinary(res, 200, zip, { contentType: 'application/zip', filename });
});

/* ---------------- 3. 全库备份打包 ---------------- */

api.get('/api/export/backup.zip', async (req, res) => {
  const { readdirSync, readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const dataDir = join(process.cwd(), 'data');
  const files = [];
  for (const name of readdirSync(dataDir)) {
    if (!/^(project|novel)-[\w-]+\.json$/.test(name)) continue;
    files.push({ name: `data/${name}`, content: readFileSync(join(dataDir, name)) });
  }
  const novels = studio.listBooks();
  const index = await projects.listProjects();
  files.push({
    name: '索引摘要.json',
    content: JSON.stringify({ generatedAt: new Date().toISOString(), projects: index, novels }, null, 2),
  });
  const zip = await exportService.buildZip(files, { comment: 'Miku AI 创作平台 · 全库备份' });
  const filename = `miku-backup-${today()}.zip`;
  indexDb.recordExport({ kind: 'backup', target: 'all', filename, bytes: zip.length });
  sendBinary(res, 200, zip, { contentType: 'application/zip', filename });
});

/* ---------------- 4. 图片处理（sharp） ---------------- */

api.get('/api/images/list', (req, res) => {
  sendJson(res, 200, imageService.listImages({
    limit: requireInt(req.query.limit ?? 60, 'limit', { min: 1, max: 200 }),
    dir: req.query.dir ?? 'canvas/data',
  }));
});

api.get('/api/images/info', async (req, res) => {
  if (!req.query.path) throw badRequest('缺少 path');
  sendJson(res, 200, await imageService.info(req.query.path));
});

/** 统一图片操作入口：op=thumb|cover|watermark|compress，直接返回图片二进制。 */
api.get('/api/images/op', async (req, res) => {
  const path = req.query.path;
  if (!path) throw badRequest('缺少 path');
  const op = req.query.op ?? 'thumb';
  const format = req.query.format;
  let out;
  let filename;
  const stem = String(path).split(/[\\/]/).pop().replace(/\.[^.]+$/, '') || 'image';

  if (op === 'thumb') {
    out = await imageService.thumbnail(path, { width: req.query.width ?? 320, format: format ?? 'webp', quality: req.query.quality ?? 82 });
    filename = `${stem}-thumb.${format === 'png' ? 'png' : 'webp'}`;
  } else if (op === 'cover') {
    out = await imageService.coverCrop(path, { width: req.query.width ?? 816, height: req.query.height ?? 1086, format: format ?? 'jpg', quality: req.query.quality ?? 88 });
    filename = `${stem}-cover.${format === 'png' ? 'png' : 'jpg'}`;
  } else if (op === 'watermark') {
    out = await imageService.watermarkText(path, { text: req.query.text ?? 'Miku AI', opacity: req.query.opacity ?? 0.55, format: format ?? 'png' });
    filename = `${stem}-wm.${format === 'jpg' ? 'jpg' : 'png'}`;
  } else if (op === 'compress') {
    out = await imageService.compress(path, { maxWidth: req.query.width ?? 1920, quality: req.query.quality ?? 78 });
    indexDb.recordExport({ kind: 'image-compress', target: path, filename: `${stem}-c`, bytes: out.after });
    sendJson(res, 200, { before: out.before, after: out.after, savedPercent: out.savedPercent });
    return;
  } else {
    throw badRequest(`未知 op：${op}（可用 thumb / cover / watermark / compress）`);
  }
  sendBinary(res, 200, out.buffer, { contentType: out.contentType, filename, inline: true });
});

/* ---------------- 5. SQLite 索引与统计 ---------------- */

api.get('/api/index/stats', (req, res) => sendJson(res, 200, indexDb.stats()));

api.post('/api/index/sync', async (req, res) => {
  await waitHydrate();
  sendJson(res, 200, await indexService.syncNow());
});

api.get('/api/index/exports', (req, res) => sendJson(res, 200, {
  items: indexDb.listExports({ limit: req.query.limit ?? 20 }),
}));

/* ---------------- 6. 定时任务 ---------------- */

api.get('/api/scheduler', (req, res) => sendJson(res, 200, schedulerService.list()));

api.post('/api/scheduler/:id/run', async (req, res) => {
  sendJson(res, 200, await schedulerService.execute(req.params.id, 'manual'));
});

api.post('/api/scheduler/:id/stop', (req, res) => {
  const ok = schedulerService.stop(req.params.id);
  sendJson(res, ok ? 200 : 404, { ok, id: req.params.id });
});

api.post('/api/scheduler/:id/start', (req, res) => {
  const ok = schedulerService.startOne(req.params.id);
  sendJson(res, ok ? 200 : 404, { ok, id: req.params.id });
});

/* ---------------- 7. openai SDK 通道（可选传输层） ---------------- */

api.get('/api/llm/sdk/status', async (req, res) => {
  const saved = normalizeSettings(settingsRepo.getSettings() ?? {});
  let sdkAvailable = false;
  let sdkError = '';
  try {
    const { loadSdk } = await import('../agent/openaiTransport.js');
    await loadSdk();
    sdkAvailable = true;
  } catch (e) {
    sdkError = e.message;
  }
  sendJson(res, 200, {
    sdkAvailable,
    sdkError,
    transport: saved.transport,
    model: saved.model,
    baseUrl: saved.baseUrl,
    configured: Boolean(saved.enabled),
  });
});

/** 用当前保存的设置真实走一次 SDK 通道，验证可用性（会消耗少量额度）。 */
api.post('/api/llm/sdk/probe', async (req, res) => {
  const saved = normalizeSettings(settingsRepo.getSettings() ?? {});
  if (!saved.enabled) throw conflict('还没有接入模型：先在「接入模型」里填 Base URL / 模型 / Key');
  const { probeSdk } = await import('../agent/openaiTransport.js');
  const r = await probeSdk(saved);
  sendJson(res, 200, { ok: true, model: r.model, reply: r.text });
});
