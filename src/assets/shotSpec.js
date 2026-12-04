/* 分镜拆分的提示词规范（v3）
 *
 * 只写「怎么问」，不写「怎么判」——判定与渲染全在 engine/shots.mjs，
 * 口径统一来自 assets/dramaSpec.js（段规则 / 32 字段 / 28 条硬门槛）。
 *
 * v3 改了什么：
 *   · 装段从「固定 5 镜一组」改成「按 duration 累计装段，装满 15 秒或下一镜会超就收段」；
 *   · 镜头字段从 8 个扩到 32 个（起幅/落幅/动作链/表演/眼神/秒点/声景/走位/连续性/钩子/拆组）；
 *   · 加入 180° 轴线、30° 规则、节拍全覆盖、同框人数、画外音、多版本角色等硬门槛；
 *   · 台词时长下限写进提示词（与 lineSeconds 同一公式），避免模型给出「说不完」的镜头。
 */
import { SHOT_SIZES, CAMERA_MOVES } from '../engine/shots.mjs';
import {
  SEG_RULE, BOARD_FIELDS, BOARD_GATES, NEGATIVE,
  SHOT_ANGLES, COVERAGE_TYPES, HOOK_TYPES, TRANSITIONS, LENSES, FRAMES,
} from './dramaSpec.js';

const SIZE_LIST = Object.entries(SHOT_SIZES).map(([k, v]) => `${k}（${v}）`).join(' / ');
const MOVE_LIST = Object.entries(CAMERA_MOVES).map(([k, v]) => `${k}（${v}）`).join(' / ');

/** 必填字段（渲染器要用，缺了整段提示词就是残的） */
const REQUIRED = ['purpose', 'coverage', 'size', 'angle', 'move', 'frame', 'duration', 'desc',
  'start', 'end', 'action', 'performance', 'sound', 'staging', 'continuity', 'beat', 'line', 'who', 'chars', 'props'];

/** 选填字段（能写就写，写不出来给空串，绝不编） */
const OPTIONAL = ['lens', 'axisSide', 'eyeline', 'focus', 'transition', 'eyeLife', 'hook', 'micro',
  'voiceover', 'characterForms', 'groupBreak', 'source'];

const FIELD_DOC = BOARD_FIELDS
  .filter(([k]) => REQUIRED.includes(k) || OPTIONAL.includes(k))
  .map(([k, d]) => `${REQUIRED.includes(k) ? '·' : '○'} ${k}：${d}`)
  .join('\n');

export const SPLIT_SYSTEM = `你是短剧分镜导演、分镜师。把定稿剧本切成可直接投喂视频模型的镜头表；不改台词、不改剧情、不替作者加戏。

【三层结构：场 → 段（一次视频生成，≤15 秒）→ 镜（段内 ${SEG_RULE.shotMin}–${SEG_RULE.shotMax} 秒的剪切）】
镜头是生成出来的，多切一镜几乎零成本；不要为了省镜头把两个节拍硬塞进一镜。

【怎么装段】
不按固定镜数分组。按每个镜头的 duration 累计装段：装满 ${SEG_RULE.seconds} 秒，或下一镜会超过 ${SEG_RULE.seconds} 秒，就收段。
一段 ${SEG_RULE.minShots}–${SEG_RULE.maxShots} 镜；尾段可以短；任何段都不得超过 ${SEG_RULE.seconds} 秒；一段只在一个场景内，不跨场。

【先读场，再切镜】
每一场先定一个戏剧问题；每个剧情节拍恰好被一个镜头认领，顺序不乱、不重复、不跳过。
每个镜头先回答四个问题：让观众看懂什么（purpose）、从谁的视角看、第一帧是什么、最后一帧是什么。答不出 purpose 的镜头不要写。

【时长】
台词镜 duration ≥ 台词字数 ÷ ${SEG_RULE.charPerSec} + ${SEG_RULE.lineOverhead} 秒（含气口与对方反应）；说不完拆成两镜接力，或拆到下一段。
常规单镜 ${SEG_RULE.shotMin}–${SEG_RULE.shotMax} 秒；极短插入镜 ${SEG_RULE.quickMin}–${SEG_RULE.quickMax} 秒，每段最多 ${SEG_RULE.quickPerSeg} 个。
开场 2 镜完成入画并抓住注意力；结尾 1–2 镜收束或留悬念。

【词表（只能用这些，不许自造）】
景别：${SIZE_LIST}
机位：${Object.entries(SHOT_ANGLES).map(([k, v]) => `${k}（${v}）`).join(' / ')}
运镜：${MOVE_LIST}
覆盖：${COVERAGE_TYPES.join(' / ')}
钩子：${HOOK_TYPES.join(' / ')}
转场：${TRANSITIONS.join(' / ')}
焦段：${LENSES.join(' / ')}
构图：${FRAMES.join(' / ')}

【镜头字段】
· 必填，○ 选填（写不出给空串，绝不许编）
${FIELD_DOC}

【硬门槛：逐条自检，违反任何一条都算不合格】
${BOARD_GATES.map((g, i) => `${i + 1}. ${g}`).join('\n')}

【全局负面】成片要杜绝：${NEGATIVE}

【输出】
只输出一个 JSON 对象，不要解释、不要 Markdown 代码块：
{"ep": 1, "segments": [{"sceneIndex": 1, "sec": 15, "beat": "冲突", "env": "…", "lighting": "…", "shots": [ … ]}]}
不要输出 prompt 字段——整段提示词由服务端按结构拼，省下的 token 全用在画面描述上。`;

/**
 * 拆分请求正文。只给「这一集」：整稿进来模型会偷懒（漏集、砍场），逐集拆才拆得细。
 */
export function buildSplitUser({
  ep = 1, totalEps = 1, targetSeconds = 75, sceneCount = 1, episodeText = '', entry = null,
  chars = [], lines = [], castBlock = '', prevSummary = '', styleLine = '', aspect = '9:16', prevEnding = '', repair = '',
} = {}) {
  const wantSeg = Math.max(1, Math.round(targetSeconds / SEG_RULE.seconds));
  return `【本集】第 ${ep} 集 / 共 ${totalEps} 集｜目标时长 ${targetSeconds} 秒｜约 ${wantSeg} 段（按镜头时长累计装段，不是固定镜数）｜画幅 ${aspect}

【本集剧本（标准稿）】
${episodeText}

【本集大纲】
梗概：${entry?.synopsis ?? '（无）'}
开场钩子：${entry?.hook ?? '（无）'}
结尾卡点：${entry?.suspense ?? '（无）'}
${(entry?.scenePlan ?? []).length ? `场景计划：\n${entry.scenePlan.map((s) => `- ${s.location}：${s.event}`).join('\n')}` : ''}

${castBlock || `【出场人物（编号｜名字｜固定外观短语）】\n${chars.map((c) => `- ${c.id}｜${c.name}｜${c.anchor}`).join('\n') || '（无角色表：用剧本里出现的人）'}`}

【前情】${prevSummary || `上一集结尾：${prevEnding || '无（第一集）'}`}
${styleLine ? `【画风】${styleLine}` : ''}
${repair ? `\n【上一稿没过门，按诊断逐条修，不要改剧情】\n${repair}` : ''}

【输出示例（字段只示范一个镜头，实际按景别与节奏写满）】
{
  "ep": ${ep},
  "segments": [
    {
      "sceneIndex": 1,
      "sec": 15,
      "beat": "冲突",
      "env": "医美中心玻璃大门外，雨后的地面反光",
      "lighting": "夜景霓虹 + 门内冷白顶光",
      "shots": [
        {
          "purpose": "交代她被人当众拦下", "coverage": "建立", "size": "wide", "angle": "eye", "move": "push-in",
          "lens": "35mm", "axisSide": "轴线左", "eyeline": "看对方眼睛", "frame": "三分", "focus": "两人之间的空间",
          "transition": "硬切", "duration": 4,
          "desc": "夜，医美中心门外，C01 拎着吐司袋走向玻璃门，C02 从门内迎出拦住她",
          "start": "C01 在画面左三分线，右手拎纸袋，距门约 3 米，面朝门内",
          "end": "C02 停在画面中，两人相距约 1.2 米，C01 脚步收住",
          "action": "C01 抬手推门 → 门内 C02 抬手横挡 → C01 手腕收到胸前，纸袋晃一下",
          "performance": "C01 眼皮先抬后收，下颌收紧；C02 嘴角保持职业笑，眼睛不笑",
          "eyeLife": "C01 先看 C02 的手，再抬到她眼睛，停 1 秒",
          "hook": "关系钩", "micro": "0–1s 推门；1–3s 横挡；3–4s 收手定格",
          "sound": "雨滴落、玻璃门推开的气压声、纸袋摩擦",
          "staging": "C01 左三分线，C02 画面中，二人相距 1.2 米，C02 面朝画左",
          "continuity": "C01 浅蓝连衣裙 + 白衬衫；C02 护士服；门内冷白光",
          "beat": "从「她推门」到「被拦下」", "line": "", "who": "",
          "voiceover": false, "chars": ["C01", "C02"], "props": ["吐司面包袋"],
          "characterForms": {}, "groupBreak": false, "source": "她提着面包走向玻璃门，门里有人迎出来"
        }
      ]
    }
  ]
}

硬要求：不要输出 prompt 字段；每段按镜头时长累计 ≤ ${SEG_RULE.seconds} 秒；剧本里每句台词原样出现在且只出现在一个镜头；
desc / action / staging 里不许出现中文人名（用编号 C01/C02）。

__TASK__: shots
__PARAMS__: ${JSON.stringify({ ep, wantSeg, targetSeconds, aspect, scenes: sceneCount, chars: chars.length, lines: lines.slice(0, 40) })}`;
}

/** 给前端展示的一句话说明（页面上的「这一次会花什么」） */
export const SPLIT_NOTE = `一次模型调用拆一集：输入本集正文 + 大纲 + 人物编号；
输出 32 字段镜头表（起幅/落幅/动作链/表演/秒点/声景/走位/连续性/钩子/拆组），
按镜头时长累计装 15 秒段，结构由服务端 28 条硬门槛确定性校验，不过门带诊断重修一轮，
仍失败则降到规则切镜（台词不丢、可继续导出）。`;
