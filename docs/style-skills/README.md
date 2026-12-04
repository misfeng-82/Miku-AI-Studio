# Miku 风格卡库 · 12 种画质风格

漫剧工作台「风格设置」用的精确风格卡。每张卡给出：风格 DNA（光线 / 色彩 / 质感 / 镜头 / 情绪）、中文提示词、English Prompt、负面提示词、适合与不适合的题材、常见坑。

## 索引

| # | 风格 | 英文 id | 核心锚点 |
|---|---|---|---|
| 01 | [电影写实](01-cinematic.md) | `cinematic` | 单侧硬光 · 明暗交界 · 青橙调 · 35mm |
| 02 | [都市剧写实](02-urban-tv.md) | `urban-tv` | 大窗自然光 · 中性白平衡 · 锐利干净 |
| 03 | [纪实跟拍](03-docu.md) | `docu` | 可用光 · 手持 · 真实颗粒 · 抓拍感 |
| 04 | [胶片质感](04-film-grain.md) | `film-grain` | 夕阳光 · 底片颗粒 · 光晕暗角 |
| 05 | [国剧质感](05-cn-drama.md) | `cn-drama` | 柔顶光 · 双轮廓光 · 暖肤色 |
| 06 | [港风写实](06-hk.md) | `hk` | 霓虹实景光 · 硬侧光 · 青绿阴影 |
| 07 | [韩剧质感](07-kr.md) | `kr` | 全柔光高调 · 奶油色 · 通透皮肤 |
| 08 | [短剧写实](08-short-drama.md) | `short-drama` | 强边缘光 · 高对比 · 竖屏戏剧性 |
| 09 | [动漫电影](09-anime-film.md) | `anime-film` | 赛璐璐平涂 · 手绘线稿 |
| 10 | [3D 国漫](10-3d-cn.md) | `3d-cn` | SSS 皮肤 · 体积光 · PBR |
| 11 | [吉卜力动画](11-ghibli.md) | `ghibli` | 水彩背景 · 暖自然光 |
| 12 | [赛博朋克](12-cyberpunk.md) | `cyberpunk` | 紫青霓虹 · 湿反光 · 雾雨 |

## 通用约定

- 真人 8 种（01–08）：必须写 `photorealistic live-action, real human actor, natural skin texture`，并显式排除 `anime, illustration, 3d render, cartoon`。
- 动画 4 种（09–12）：必须写清动画类型（2D 赛璐璐 / 3D CGI / 水彩手绘 / 赛博朋克动画），不要再混「真实毛孔」「胶片颗粒」。
- 竖屏短剧统一 `9:16`；资产参考板统一 `16:9`（左侧大头 + 右侧三视图 + 细节条）。
- 负面词三件套：`不出现字幕与文字/水印`、`五官与手指不变形`、`服装与上一镜一致`。
- 各族风格的「命门」写在每张卡的最后一节，出片不对先查那一节。

## 平台适配

| 平台 | 用法 |
|---|---|
| 即梦 / 可灵 / 通义万相 | 直接粘贴中文提示词 |
| Midjourney | 用 English Prompt，自带 `--ar 9:16 --style raw` |
| Stable Diffusion | English Prompt 入正向，负面词入 negative prompt |
| GPT-Image / 对话式 | 中文或英文均可，中文更稳 |
| Miku 漫剧工作台 | `src/assets/styleSkills.js` 已内置同一份数据，引擎直接取用 |
