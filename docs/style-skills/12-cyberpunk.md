# 12 · 赛博朋克 Cyberpunk

> **中**：紫青双色霓虹、湿滑地面的镜面反射、雾雨与全息投影——像《银翼杀手 2049》和《攻壳机动队》之间的世界。
> **EN**: Twin neon of magenta and cyan, mirror-wet pavement, haze, rain and holograms — the world between Blade Runner 2049 and Ghost in the Shell.

**风格锚点**：紫青霓虹 Magenta-cyan · 湿反光 Wet reflections · 雾雨 Haze & rain · 机能材质 Techwear

## 风格核心

| 维度 | 要点 |
|---|---|
| 光线 Light | 多光源：霓虹灯牌是主光，紫与青双向夹光（左紫右青或反过来）；地面与墙面反光补底；体积雾让光变成可见的光柱；没有"太阳光" |
| 色彩 Color | 洋红/紫 + 青绿双色对撞，中间用暗蓝过渡；肤色被霓虹染色（一侧偏紫一侧偏青）；高对比但暗部保留细节；点缀少量暖黄（旧灯、招牌） |
| 质感 Texture | 湿、亮、雾三件套：地面镜面反射、墙面有水痕、空气有雾；材质是机能面料、PVC、金属、全息投影薄膜、植入体发光线路；可写实也可动画，倾向半写实 CG |
| 镜头 Camera | 24–35mm 广角，低机位仰拍，轻微鱼眼；景深中等，常带前景遮挡（管道、电线、雨伞） |
| 情绪 Mood | 冷、疏离、被技术包裹的孤独；人物戴耳机 / 面罩 / 义体，不与世界对视 |

## 中文提示词

> 赛博朋克电影级画面，紫与青双色霓虹双向夹光，霓虹灯牌作为主光源，湿滑地面形成镜面反射，墙面上有水痕，空气中有体积雾与细雨，光在雾里形成可见光柱，洋红紫与青绿对撞、暗蓝过渡，肤色被霓虹染色一侧偏紫一侧偏青，高对比但暗部保留细节，机能面料、PVC、金属与全息投影薄膜材质，24mm 广角低机位仰拍，轻微鱼眼，前景有管道或电线遮挡。场景：{{场景，默认：雨夜的赛博都市街区，穿机能外套的女性站在全息广告牌下，霓虹在她湿透的头发上反光，身后是层叠的招牌与雨幕}}。禁止字幕与文字水印。

## English Prompt

```
Cyberpunk cinematic frame, magenta and cyan neon cross-lighting from both sides, neon signage as key light, mirror-wet ground reflections, water streaks on walls, volumetric haze and fine rain, visible light shafts through fog, magenta-purple against teal-cyan with dark blue transition, skin tinted by neon — purple on one side, cyan on the other, high contrast with shadow detail retained, techwear fabric, PVC, metal and holographic film materials, 24mm wide angle, low camera looking up, slight fisheye, foreground pipes or cables framing the shot. Scene: {{scene; default: a rainy cyber city block at night, a woman in a techwear jacket stands under a holographic billboard, neon reflecting on her wet hair, stacked signs and rain behind her}}. No subtitles, no text, no watermark.
```

## 负面提示词

```
晴天, 自然阳光, 暖黄田园, 高调白背景, 无霓虹, 干燥地面, 低饱和灰调, 吉卜力风, 儿童插画, 塑料廉价感, 元素堆砌, 文字乱码, 五官变形, 多余手指, 字幕, 水印
sunny day, natural sunlight, warm pastoral, high-key white, no neon, dry ground, desaturated grey, ghibli style, children's illustration, cheap plastic look, cluttered elements, garbled text, deformed face, extra fingers, subtitles, watermark
```

## 适合 / 不适合

- **适合**：科幻、未来都市、义体与 AI 题材；夜景、雨夜、地下城；单人辨识度高的角色造型。
- **不适合**：古装、田园、家庭伦理；白天戏（霓虹失去意义）。

## 常见坑

1. 霓虹写成「彩色灯光」→ 出图变成廉价 KTV。必须写「紫青双向夹光」。
2. 忘了「湿 + 雾」→ 少了反射与光柱，赛博味只剩一半。
3. 让模型写字 → 招牌上全是乱码。负面词里必须加 `garbled text`，宁可让招牌虚化。
