/* 画布持久化路由：/api/canvases /api/assets /api/history
 *
 * 单独一个 router 文件，server.js 只挂一行，
 * 生成逻辑那部分一行都不用动。
 */

import express from 'express';
import { existsSync, createReadStream } from 'node:fs';
import * as S from './storage.js';

const r = express.Router();

const wrap = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (e) {
    res.status(400).json({ error: e.message || '请求失败' });
  }
};

/* ---------------- 画布 ---------------- */

r.get('/api/canvases', wrap(async (_req, res) => {
  res.json({ canvases: S.listCanvases() });
}));

r.post('/api/canvases', wrap(async (req, res) => {
  const { name, cloneFrom } = req.body || {};
  let data = null;
  if (cloneFrom) {
    const src = S.getCanvas(cloneFrom);
    if (src) data = { nodes: JSON.parse(JSON.stringify(src.nodes || [])), edges: [], groups: [], view: src.view };
  }
  const doc = S.createCanvas({ name: name || '未命名画布', data });
  res.json(doc);
}));

r.get('/api/canvases/:id', wrap(async (req, res) => {
  const doc = S.getCanvas(req.params.id);
  if (!doc) return res.status(404).json({ error: '画布不存在' });
  res.json(doc);
}));

r.put('/api/canvases/:id', wrap(async (req, res) => {
  const { name, view, nodes, edges, groups } = req.body || {};
  if (!S.getCanvas(req.params.id)) S.createCanvas({ id: req.params.id, name: name || '未命名画布' });
  const doc = S.saveCanvas(req.params.id, {
    ...(name !== undefined ? { name } : {}),
    ...(view !== undefined ? { view } : {}),
    ...(nodes !== undefined ? { nodes } : {}),
    ...(edges !== undefined ? { edges } : {}),
    ...(groups !== undefined ? { groups } : {}),
  });
  res.json({ ok: true, updatedAt: doc.updatedAt });
}));

r.delete('/api/canvases/:id', wrap(async (req, res) => {
  S.deleteCanvas(req.params.id);
  res.json({ ok: true });
}));

r.get('/api/canvases/:id/versions', wrap(async (req, res) => {
  res.json({ versions: S.listVersions(req.params.id) });
}));

r.post('/api/canvases/:id/restore', wrap(async (req, res) => {
  const ts = Number(req.body?.ts);
  if (!Number.isFinite(ts)) return res.status(400).json({ error: '缺少快照时间戳' });
  const doc = S.restoreVersion(req.params.id, ts);
  if (!doc) return res.status(404).json({ error: '快照不存在' });
  res.json(doc);
}));

/* ---------------- 资产库 ---------------- */

r.get('/api/assets', wrap(async (req, res) => {
  const { kind, q, limit, offset } = req.query;
  res.json(S.listAssets({
    kind,
    q,
    limit: Number(limit) || 200,
    offset: Number(offset) || 0,
  }));
}));

r.post('/api/assets', wrap(async (req, res) => {
  const { url, name, kind, prompt, params, tags, canvasId, nodeId, nodeTitle } = req.body || {};
  if (!url) return res.status(400).json({ error: '缺少 url' });
  const entry = await S.addAssetFromUrl(url, { name, kind, prompt, params, tags, canvasId, nodeId, nodeTitle });
  res.json(entry);
}));

r.delete('/api/assets/:id', wrap(async (req, res) => {
  res.json({ ok: S.deleteAsset(req.params.id) });
}));

// 素材文件直出：/assets/<file>，带 Range 支持（视频要能拖进度条）
r.get('/assets/:file', wrap(async (req, res) => {
  const p = S.assetPath(req.params.file);
  if (!p) return res.status(404).end();
  const stat = existsSync(p) ? (await import('node:fs')).statSync(p) : null;
  const mime = req.params.file.endsWith('.mp4') ? 'video/mp4'
    : req.params.file.endsWith('.webm') ? 'video/webm'
      : req.params.file.endsWith('.mp3') ? 'audio/mpeg'
        : req.params.file.endsWith('.wav') ? 'audio/wav'
          : `image/${req.params.file.split('.').pop().replace('jpg', 'jpeg')}`;
  const range = req.headers.range;
  if (range && stat) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    const start = m && m[1] ? Number(m[1]) : 0;
    const end = m && m[2] ? Number(m[2]) : stat.size - 1;
    res.writeHead(206, {
      'content-type': mime,
      'content-range': `bytes ${start}-${end}/${stat.size}`,
      'accept-ranges': 'bytes',
      'content-length': end - start + 1,
    });
    createReadStream(p, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, { 'content-type': mime, 'content-length': stat?.size ?? 0, 'accept-ranges': 'bytes' });
  createReadStream(p).pipe(res);
}));

/* ---------------- 生成历史 ---------------- */

r.get('/api/history', wrap(async (req, res) => {
  res.json({ items: S.listHistory({ canvasId: req.query.canvasId, limit: Number(req.query.limit) || 100 }) });
}));

r.post('/api/history', wrap(async (req, res) => {
  res.json(S.addHistory(req.body || {}));
}));

r.delete('/api/history', wrap(async (_req, res) => {
  res.json({ ok: S.clearHistory() });
}));

export default r;
