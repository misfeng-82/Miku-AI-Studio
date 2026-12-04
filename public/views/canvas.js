/* 无限画布：iframe 嵌入子服务（/canvas → 独立 Express 进程）
 *
 * 布局要点：这一页要铺满整个窗口。
 * 主程序的 .content 默认是 max-width:1180px + 24px 内边距（居中的卡片式内容区），
 * 画布放进去就会在右边留一大片底色。这里用 :has() 给父容器打补丁，
 * 把长宽限制和内边距全部去掉，标题说明区隐藏，画布直接顶住顶栏下方的空间。
 * iframe 的 onload 再补一个 .cv-mode 类做兜底（:has 不被支持的老内核也能铺满）。
 *
 * 遮罩是本视图内部的兄弟节点，用 this.nextElementSibling 移除，不走全局 getElementById，
 * 避免被 uicheck 当成 index.html 里应存在的全局 DOM id。
 */
export function viewCanvas() {
  return `
    <style>
      .content:has(> .cv-full), .content.cv-mode { max-width: none; padding: 0; }
      .content:has(> .cv-full) .view-head, .content.cv-mode .view-head { display: none; }
      .cv-full {
        position: relative; width: 100%;
        height: calc(100vh - var(--topbar-h) - 1px);
        min-height: 420px; overflow: hidden;
        background: #F6F7F9; border: 0; border-radius: 0;
      }
      .cv-full iframe { display: block; width: 100%; height: 100%; border: 0; }
    </style>
    <div class="view-head">
      <h2>无限画布</h2>
      <p class="muted">节点式创作工作台：剧本 → 分镜 → 图片 → 视频，真实对接 AutoDL 生成。也可以 <a href="/canvas/" target="_blank" rel="noreferrer">在新窗口打开</a>。</p>
    </div>
    <div class="cv-full">
      <iframe src="/canvas/" title="无限画布"
        onload="this.nextElementSibling && this.nextElementSibling.remove(); try { this.closest('.content')?.classList.add('cv-mode'); } catch (e) {}"></iframe>
      <div data-canvas-boot="1" style="position:absolute;inset:0;display:grid;place-items:center;color:#888;font-size:13px;background:#F6F7F9">
        画布服务启动中…（首次约 2 秒；若长时间无响应，重启平台或手动运行 canvas/server.js）
      </div>
    </div>`;
}

/* 本视图没有 data-run 按钮，按项目约定导出空 runners，供 uicheck 的接线校验通过。 */
export const runners = {};
