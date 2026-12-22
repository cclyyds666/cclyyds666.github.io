import express from 'express';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import crypto from 'node:crypto';
import { createToken, hashPassword, verifyPassword } from './auth.js';
import { createDatabase } from './db/database.js';
import {
  MAX_PROJECT_PHOTOS,
  isValidProjectId,
  normalizeProjectId,
  parsePhotoUpdatePayload,
  parsePhotoUploadPayload,
  parseProjectPayload,
  photoCoverPath,
  photoResponse,
  projectResponse
} from './db/projects.js';
import { authRequired } from './middleware/authRequired.js';

const DEFAULT_AI_API_BASE_URL = 'https://apihub.agnes-ai.com/v1';
const DEFAULT_AI_MODEL = 'agnes-1.5-flash';
const FALLBACK_DAILY_QUOTE = '愿你今天也能把普通日子，过成一首温柔的小诗。';
const MAX_POST_TITLE_LENGTH = 80;
// base64 图片会显著膨胀：5 张压缩图约 1–1.5MB 文本，留足余量
const MAX_POST_CONTENT_LENGTH = 2_000_000;
const MAX_AI_PROMPT_LENGTH = Number.parseInt(process.env.AI_PROMPT_MAX_CHARS || '4000', 10) || 4000;
const MAX_LIST_CONTENT_CHARS = 800;
const AI_RATE_WINDOW_MS = 60_000;
const AI_RATE_MAX_REQUESTS = 20;
const WRITE_RATE_WINDOW_MS = 60_000;
const WRITE_RATE_MAX_REQUESTS = 30;
let dailyQuoteCache = { date: '', quote: '' };
const aiRateBuckets = new Map();
const writeRateBuckets = new Map();

const __dirname = dirname(fileURLToPath(import.meta.url));
const publicDir = join(__dirname, '..', 'public');
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

function cleanText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function publicUser(row) {
  return {
    id: row.id,
    username: row.username,
    nickname: row.nickname || null,
    avatarUrl: row.avatar_url || null,
    createdAt: row.created_at
  };
}

function parsePagination(query) {
  const requestedLimit = Number.parseInt(query.limit, 10);
  const requestedOffset = Number.parseInt(query.offset, 10);
  const limit = Number.isFinite(requestedLimit) ? Math.min(Math.max(requestedLimit, 1), MAX_LIMIT) : DEFAULT_LIMIT;
  const offset = Number.isFinite(requestedOffset) ? Math.max(requestedOffset, 0) : 0;

  return { limit, offset };
}

function postResponse(post, { summarize = false } = {}) {
  let content = post.content || '';
  let truncated = false;

  if (summarize) {
    // Strip embedded base64 images from list payloads to keep homepage fast.
    content = content.replace(/!\[[^\]]*]\(data:image\/[a-zA-Z0-9.+-]+;base64,[^)]+\)/g, '[图片]');
    if (content.length > MAX_LIST_CONTENT_CHARS) {
      content = `${content.slice(0, MAX_LIST_CONTENT_CHARS)}…`;
      truncated = true;
    }
  }

  return {
    id: post.id,
    title: post.title,
    content,
    author: post.author,
    createdAt: post.created_at,
    updatedAt: post.updated_at,
    truncated: summarize ? truncated || /\[图片]/.test(content) : false
  };
}

function messageResponse(message) {
  return {
    id: message.id,
    name: message.name,
    content: message.content,
    createdAt: message.created_at
  };
}

function cleanBaseUrl(value) {
  const input = cleanText(value);
  if (!input) return '';
  try {
    return new URL(input).toString().replace(/\/$/, '');
  } catch {
    return '';
  }
}

function currentChinaTimeContext() {
  const now = new Date();
  const formatter = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'long',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  });
  return `当前中国标准时间（UTC+8，Asia/Shanghai）是：${formatter.format(now)}。如果用户询问当前时间、日期或星期，请以这个时间为准。你不能实时联网查询天气；如果用户询问天气，请说明需要接入天气接口才能获取实时天气。`;
}

function enforceRateLimit(buckets, key, windowMs, maxRequests) {
  const bucketKey = String(key || 'anonymous');
  const now = Date.now();
  const bucket = buckets.get(bucketKey) || { count: 0, resetAt: now + windowMs };

  if (now >= bucket.resetAt) {
    bucket.count = 0;
    bucket.resetAt = now + windowMs;
  }

  bucket.count += 1;
  buckets.set(bucketKey, bucket);

  if (bucket.count > maxRequests) {
    const error = new Error('请求过于频繁，请稍后再试。');
    error.status = 429;
    throw error;
  }
}

function enforceAiRateLimit(userId) {
  enforceRateLimit(aiRateBuckets, userId, AI_RATE_WINDOW_MS, AI_RATE_MAX_REQUESTS);
}

function enforceWriteRateLimit(req, action) {
  const ip = req.ip || req.connection?.remoteAddress || 'unknown';
  enforceRateLimit(writeRateBuckets, `${action}:${ip}`, WRITE_RATE_WINDOW_MS, WRITE_RATE_MAX_REQUESTS);
}

function rateLimitOrReject(req, res, action) {
  try {
    enforceWriteRateLimit(req, action);
    return true;
  } catch (error) {
    res.status(429).json({ message: error.message || '请求过于频繁，请稍后再试。' });
    return false;
  }
}

function mapAiError(error) {
  const status = Number(error?.status) || 502;
  if (status === 401 || status === 403) {
    return { status: 502, message: 'AI 服务鉴权失败，请稍后再试。' };
  }
  if (status === 429) {
    return { status: 429, message: '请求过于频繁，请稍后再试。' };
  }
  if (status === 500 && /尚未配置/.test(String(error?.message || ''))) {
    return { status: 503, message: 'AI 服务尚未配置，请联系站长。' };
  }
  return { status: status >= 400 && status < 600 ? status : 502, message: 'AI 服务暂时不可用，请稍后再试。' };
}

function configuredAdminUsernames() {
  return [process.env.ADMIN_USERNAMES, process.env.ADMIN_USERNAME]
    .filter((value) => typeof value === 'string' && value.trim())
    .flatMap((value) => value.split(','))
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean);
}

async function isSiteAdmin(pool, user) {
  if (!user) return false;

  const admins = configuredAdminUsernames();
  if (admins.length > 0) {
    return admins.includes(String(user.username || '').toLowerCase());
  }

  // 未配置 ADMIN_USERNAME(S) 时，默认最早注册的账号为站长
  const { rows } = await pool.query('SELECT id FROM users ORDER BY id ASC LIMIT 1');
  return rows.length > 0 && rows[0].id === user.id;
}

async function requestAiCompletion(messages) {
  const baseUrl = cleanBaseUrl(process.env.AI_API_BASE_URL || DEFAULT_AI_API_BASE_URL);
  const apiKey = cleanText(process.env.AI_API_KEY);
  const model = cleanText(process.env.AI_MODEL) || DEFAULT_AI_MODEL;

  if (!apiKey) {
    const error = new Error('AI 服务尚未配置 API Key。');
    error.status = 500;
    throw error;
  }

  const contextMessages = [{ role: 'system', content: currentChinaTimeContext() }, ...messages];

  let response;
  try {
    response = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({ model, messages: contextMessages })
    });
  } catch {
    const error = new Error('AI 上游网络错误。');
    error.status = 502;
    throw error;
  }

  const text = await response.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = {};
  }

  if (!response.ok) {
    const error = new Error(data?.error?.message || data?.message || 'AI 请求失败。');
    error.status = response.status;
    throw error;
  }

  return cleanText(data?.choices?.[0]?.message?.content);
}

async function ownsPost(pool, postId, userId) {
  const { rows } = await pool.query('SELECT user_id FROM posts WHERE id = $1', [postId]);
  if (rows.length === 0) return null;
  return rows[0].user_id === userId;
}

export function resetDailyQuoteCacheForTest() {
  dailyQuoteCache = { date: '', quote: '' };
}

export function createApp(options = {}) {
  const db = options.db || createDatabase(options.dbPath);
  const { pool } = db;
  const app = express();

  app.locals.db = db;
  app.set('trust proxy', 1);

  const adminRequired = async (req, res, next) => {
    try {
      if (await isSiteAdmin(pool, req.user)) return next();
      return res.status(403).json({ message: '仅站长可以访问管理功能。' });
    } catch {
      return res.status(500).json({ message: '管理鉴权失败，请稍后重试。' });
    }
  };

  app.use((req, res, next) => {
    const allowedOrigins = (process.env.ALLOWED_ORIGINS || '')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean);
    const origin = req.get('origin');

    if (origin && allowedOrigins.includes(origin)) {
      res.set('Access-Control-Allow-Origin', origin);
      res.set('Vary', 'Origin');
    }

    res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.set('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');

    if (req.method === 'OPTIONS') return res.sendStatus(204);
    return next();
  });

  // Compat: older sendBeacon string bodies arrive as text/plain JSON
  app.use(express.text({ type: ['text/plain', 'text/*'], limit: '32kb' }));
  app.use(express.json({ limit: '6mb' }));
  app.use((req, _res, next) => {
    if (typeof req.body === 'string' && req.body.trim()) {
      try {
        req.body = JSON.parse(req.body);
      } catch {
        /* leave as string */
      }
    }
    return next();
  });
  app.use(express.static(publicDir));

  app.get('/', (req, res) => {
    res.sendFile(join(publicDir, 'index.html'));
  });

  app.get('/api/health', async (req, res) => {
    try {
      await pool.query('SELECT 1');
      res.json({ ok: true, service: 'personal-site-api', db: 'connected' });
    } catch {
      res.status(503).json({ ok: false, service: 'personal-site-api', db: 'disconnected' });
    }
  });

  app.get('/api/ai/config', authRequired, (_req, res) => {
    res.json({
      enabled: Boolean(process.env.AI_API_KEY),
      model: cleanText(process.env.AI_MODEL) || DEFAULT_AI_MODEL
    });
  });

  app.post('/api/ai/chat', authRequired, async (req, res) => {
    const prompt = cleanText(req.body?.prompt);

    if (!prompt) {
      return res.status(400).json({ message: '请输入要提问的内容。' });
    }
    if (prompt.length > MAX_AI_PROMPT_LENGTH) {
      return res.status(400).json({ message: `提问内容过长，请控制在 ${MAX_AI_PROMPT_LENGTH} 字以内。` });
    }

    try {
      enforceAiRateLimit(req.user.id);
      const answer = await requestAiCompletion([{ role: 'user', content: prompt }]);
      return res.json({ answer });
    } catch (error) {
      const mapped = mapAiError(error);
      return res.status(mapped.status).json({ message: mapped.message });
    }
  });

  app.get('/api/ai/daily-quote', async (req, res) => {
    const today = new Date().toISOString().slice(0, 10);
    if (dailyQuoteCache.date === today && dailyQuoteCache.quote) {
      return res.json({ quote: dailyQuoteCache.quote, date: today, cached: true });
    }

    try {
      enforceAiRateLimit(`quote:${req.ip || 'unknown'}`);
      const quote = await requestAiCompletion([
        {
          role: 'user',
          content: '请为个人网站“陈同学的秘密花园”生成一句今日签。要求：中文，温柔、诗意、青春、校园感，不超过40个字，不要解释，只输出句子。'
        }
      ]);
      dailyQuoteCache = { date: today, quote: quote || FALLBACK_DAILY_QUOTE };
      return res.json({ quote: dailyQuoteCache.quote, date: today, cached: false });
    } catch (error) {
      if (error?.status === 429) {
        return res.json({ quote: FALLBACK_DAILY_QUOTE, date: today, cached: false });
      }
      return res.json({ quote: FALLBACK_DAILY_QUOTE, date: today, cached: false });
    }
  });

  // ----- 记录访问 -----
  app.post('/api/visit', async (req, res) => {
    const ip = req.ip || req.connection?.remoteAddress || 'unknown';
    const path = cleanText(req.body?.path) || '/';
    const hash = crypto.createHash('sha256').update(ip).digest('hex').slice(0, 8);
    try {
      await pool.query('INSERT INTO visits (ip_hash, path) VALUES ($1, $2)', [hash, path]);
      return res.json({ ok: true });
    } catch {
      return res.status(503).json({ ok: false, message: '访问统计暂时不可用。' });
    }
  });

  // ----- 获取访问总数 -----
  app.get('/api/visits/count', async (_req, res) => {
    try {
      const { rows } = await pool.query('SELECT COUNT(*)::int AS count FROM visits');
      return res.json({ total: rows[0].count });
    } catch {
      return res.status(503).json({ message: '访问统计暂时不可用。' });
    }
  });

  // ----- 项目列表（公开，首页展示用） -----
  const PHOTO_META_COLUMNS = 'id, project_id, caption, alt, width, height, sort_order, created_at';

  async function listProjectPhotos(projectId) {
    const { rows } = await pool.query(
      `SELECT ${PHOTO_META_COLUMNS} FROM project_photos WHERE project_id = $1 ORDER BY sort_order ASC, id ASC`,
      [projectId]
    );
    return rows.map(photoResponse);
  }

  async function listAllProjectPhotos() {
    const { rows } = await pool.query(
      `SELECT ${PHOTO_META_COLUMNS} FROM project_photos ORDER BY project_id ASC, sort_order ASC, id ASC`
    );
    const grouped = new Map();
    for (const row of rows) {
      const list = grouped.get(row.project_id) || [];
      list.push(photoResponse(row));
      grouped.set(row.project_id, list);
    }
    return grouped;
  }

  async function listProjects() {
    const { rows } = await pool.query(
      'SELECT * FROM projects ORDER BY sort_order ASC, created_at ASC, id ASC'
    );
    let photosByProject = new Map();
    try {
      photosByProject = await listAllProjectPhotos();
    } catch {
      // 照片表异常不影响项目列表本身
    }
    return rows.map((row) => ({
      ...projectResponse(row),
      photos: photosByProject.get(row.id) || []
    }));
  }

  app.get('/api/projects', async (_req, res) => {
    try {
      const items = await listProjects();
      return res.json({ items, updatedAt: new Date().toISOString() });
    } catch {
      return res.status(503).json({ message: '项目列表暂时不可用。' });
    }
  });

  // ----- 项目照片（公开读取，长缓存） -----
  app.get('/api/projects/:id/photos/:photoId', async (req, res) => {
    const projectId = normalizeProjectId(req.params.id);
    if (!isValidProjectId(projectId) || !/^\d+$/.test(req.params.photoId)) {
      return res.status(404).json({ message: '没有找到这张照片。' });
    }
    const photoId = Number(req.params.photoId);
    const wantThumb = req.query.size === 'thumb' || req.query.size === 'thumbnail';
    try {
      const { rows } = await pool.query(
        'SELECT mime, data, thumb_mime, thumb_data FROM project_photos WHERE id = $1 AND project_id = $2 LIMIT 1',
        [photoId, projectId]
      );
      if (!rows.length) return res.status(404).json({ message: '没有找到这张照片。' });
      const row = rows[0];
      const useThumb = Boolean(wantThumb && row.thumb_data);
      const body = Buffer.from(useThumb ? row.thumb_data : row.data);
      if (!body.length) return res.status(404).json({ message: '没有找到这张照片。' });
      res.set('Content-Type', useThumb ? (row.thumb_mime || 'image/jpeg') : (row.mime || 'image/jpeg'));
      res.set('Cache-Control', 'public, max-age=31536000, immutable');
      res.set('X-Content-Type-Options', 'nosniff');
      return res.status(200).send(body);
    } catch {
      return res.status(503).json({ message: '照片暂时无法加载。' });
    }
  });

  // ----- 项目管理（仅站长，供 /manage 后台使用） -----
  app.get('/api/admin/projects', authRequired, adminRequired, async (_req, res) => {
    try {
      const items = await listProjects();
      return res.json({ items, updatedAt: new Date().toISOString() });
    } catch {
      return res.status(503).json({ message: '项目列表暂时不可用。' });
    }
  });

  app.post('/api/admin/projects', authRequired, adminRequired, async (req, res) => {
    if (!rateLimitOrReject(req, res, 'admin-project')) return;

    const id = normalizeProjectId(req.body?.id);
    if (!isValidProjectId(id)) {
      return res.status(400).json({
        message: '项目标识需要是 2–40 位小写字母、数字或连字符，且以字母或数字开头。'
      });
    }

    const parsed = parseProjectPayload(req.body || {});
    if (parsed.error) return res.status(400).json({ message: parsed.error });

    const v = parsed.value;
    try {
      const { rows } = await pool.query(
        `INSERT INTO projects
           (id, title, glyph, accent, featured, status, year, summary, tags, link, repo, image, detail, sort_order)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12, $13, $14)
         RETURNING *`,
        [
          id,
          v.title,
          v.glyph,
          v.accent,
          v.featured,
          v.status,
          v.year,
          v.summary,
          JSON.stringify(v.tags),
          v.link,
          v.repo,
          v.image,
          v.detail,
          v.sort_order
        ]
      );
      return res.status(201).json({ item: projectResponse(rows[0]) });
    } catch (error) {
      if (error?.code === '23505' || String(error?.message).includes('duplicate key')) {
        return res.status(409).json({ message: '这个项目标识已经被使用了，请换一个。' });
      }
      return res.status(500).json({ message: '保存失败，请稍后重试。' });
    }
  });

  app.put('/api/admin/projects/:id', authRequired, adminRequired, async (req, res) => {
    if (!rateLimitOrReject(req, res, 'admin-project')) return;

    const id = normalizeProjectId(req.params.id);
    const parsed = parseProjectPayload(req.body || {});
    if (parsed.error) return res.status(400).json({ message: parsed.error });

    const v = parsed.value;
    try {
      const { rows } = await pool.query(
        `UPDATE projects
         SET title = $1, glyph = $2, accent = $3, featured = $4, status = $5, year = $6,
             summary = $7, tags = $8::jsonb, link = $9, repo = $10, image = $11, detail = $12,
             sort_order = $13, updated_at = NOW()
         WHERE id = $14
         RETURNING *`,
        [
          v.title,
          v.glyph,
          v.accent,
          v.featured,
          v.status,
          v.year,
          v.summary,
          JSON.stringify(v.tags),
          v.link,
          v.repo,
          v.image,
          v.detail,
          v.sort_order,
          id
        ]
      );
      if (rows.length === 0) {
        return res.status(404).json({ message: '没有找到这个项目，可能已被删除。' });
      }
      return res.json({ item: projectResponse(rows[0]) });
    } catch {
      return res.status(500).json({ message: '保存失败，请稍后重试。' });
    }
  });

  app.delete('/api/admin/projects/:id', authRequired, adminRequired, async (req, res) => {
    if (!rateLimitOrReject(req, res, 'admin-project')) return;

    const id = normalizeProjectId(req.params.id);
    try {
      const { rowCount } = await pool.query('DELETE FROM projects WHERE id = $1', [id]);
      if (!rowCount) return res.status(404).json({ message: '没有找到这个项目，可能已被删除。' });
      return res.status(204).end();
    } catch {
      return res.status(500).json({ message: '删除失败，请稍后重试。' });
    }
  });

  // ----- 项目照片管理（仅站长） -----
  app.post('/api/admin/projects/:id/photos', authRequired, adminRequired, async (req, res) => {
    if (!rateLimitOrReject(req, res, 'admin-photo')) return;

    const projectId = normalizeProjectId(req.params.id);
    if (!isValidProjectId(projectId)) {
      return res.status(404).json({ message: '没有找到这个项目，可能已被删除。' });
    }

    const parsed = parsePhotoUploadPayload(req.body || {});
    if (parsed.error) return res.status(400).json({ message: parsed.error });
    const v = parsed.value;

    try {
      const project = await pool.query('SELECT id FROM projects WHERE id = $1', [projectId]);
      if (!project.rows.length) {
        return res.status(404).json({ message: '没有找到这个项目，可能已被删除。' });
      }

      const countRes = await pool.query(
        'SELECT COUNT(*)::int AS count FROM project_photos WHERE project_id = $1',
        [projectId]
      );
      if ((countRes.rows[0]?.count || 0) >= MAX_PROJECT_PHOTOS) {
        return res.status(400).json({
          message: `每个项目最多上传 ${MAX_PROJECT_PHOTOS} 张照片，可先删除一些再添加。`
        });
      }

      const orderRes = await pool.query(
        'SELECT COALESCE(MAX(sort_order), -1)::int AS max FROM project_photos WHERE project_id = $1',
        [projectId]
      );
      const sortOrder = (orderRes.rows[0]?.max ?? -1) + 1;

      const { rows } = await pool.query(
        `INSERT INTO project_photos
           (project_id, caption, alt, mime, data, thumb_mime, thumb_data, width, height, sort_order)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         RETURNING ${PHOTO_META_COLUMNS}`,
        [
          projectId,
          v.caption,
          v.alt,
          v.mime,
          v.data,
          v.thumbMime,
          v.thumbData,
          v.width,
          v.height,
          sortOrder
        ]
      );
      return res.status(201).json({ photo: photoResponse(rows[0]) });
    } catch {
      return res.status(500).json({ message: '照片保存失败，请稍后重试。' });
    }
  });

  app.put('/api/admin/projects/:id/photos/order', authRequired, adminRequired, async (req, res) => {
    if (!rateLimitOrReject(req, res, 'admin-photo')) return;

    const projectId = normalizeProjectId(req.params.id);
    const rawIds = req.body?.ids;
    if (!Array.isArray(rawIds) || rawIds.length === 0) {
      return res.status(400).json({ message: '请提供需要排序的照片列表。' });
    }
    const ids = rawIds.map((value) => Number(value));
    if (ids.some((id) => !Number.isInteger(id) || id <= 0) || new Set(ids).size !== ids.length) {
      return res.status(400).json({ message: '照片排序列表格式不正确。' });
    }

    try {
      const existing = await pool.query(
        'SELECT id FROM project_photos WHERE project_id = $1',
        [projectId]
      );
      const existingIds = existing.rows.map((row) => Number(row.id));
      if (existingIds.length !== ids.length || !ids.every((id) => existingIds.includes(id))) {
        return res.status(409).json({ message: '照片列表已发生变化，请刷新页面后重试。' });
      }
      for (let index = 0; index < ids.length; index += 1) {
        await pool.query(
          'UPDATE project_photos SET sort_order = $1 WHERE id = $2 AND project_id = $3',
          [index, ids[index], projectId]
        );
      }
      return res.json({ items: await listProjectPhotos(projectId) });
    } catch {
      return res.status(500).json({ message: '保存排序失败，请稍后重试。' });
    }
  });

  app.patch('/api/admin/projects/:id/photos/:photoId', authRequired, adminRequired, async (req, res) => {
    if (!rateLimitOrReject(req, res, 'admin-photo')) return;

    const projectId = normalizeProjectId(req.params.id);
    if (!/^\d+$/.test(req.params.photoId)) {
      return res.status(404).json({ message: '没有找到这张照片。' });
    }
    const parsed = parsePhotoUpdatePayload(req.body || {});
    if (parsed.error) return res.status(400).json({ message: parsed.error });
    const v = parsed.value;

    try {
      const { rows } = await pool.query(
        `UPDATE project_photos
         SET caption = COALESCE($1, caption), alt = COALESCE($2, alt)
         WHERE id = $3 AND project_id = $4
         RETURNING ${PHOTO_META_COLUMNS}`,
        [v.caption ?? null, v.alt ?? null, Number(req.params.photoId), projectId]
      );
      if (!rows.length) return res.status(404).json({ message: '没有找到这张照片，可能已被删除。' });
      return res.json({ photo: photoResponse(rows[0]) });
    } catch {
      return res.status(500).json({ message: '保存照片说明失败，请稍后重试。' });
    }
  });

  app.delete('/api/admin/projects/:id/photos/:photoId', authRequired, adminRequired, async (req, res) => {
    if (!rateLimitOrReject(req, res, 'admin-photo')) return;

    const projectId = normalizeProjectId(req.params.id);
    if (!/^\d+$/.test(req.params.photoId)) {
      return res.status(404).json({ message: '没有找到这张照片。' });
    }
    const photoId = Number(req.params.photoId);

    try {
      const { rows } = await pool.query(
        'DELETE FROM project_photos WHERE id = $1 AND project_id = $2 RETURNING id',
        [photoId, projectId]
      );
      if (!rows.length) return res.status(404).json({ message: '没有找到这张照片，可能已被删除。' });
      await pool.query(
        'UPDATE projects SET image = $1, updated_at = NOW() WHERE id = $2 AND image = $3',
        ['', projectId, photoCoverPath(projectId, photoId)]
      );
      return res.status(204).end();
    } catch {
      return res.status(500).json({ message: '删除照片失败，请稍后重试。' });
    }
  });

  app.post('/api/admin/projects/:id/cover', authRequired, adminRequired, async (req, res) => {
    if (!rateLimitOrReject(req, res, 'admin-photo')) return;

    const projectId = normalizeProjectId(req.params.id);
    if (!isValidProjectId(projectId)) {
      return res.status(404).json({ message: '没有找到这个项目，可能已被删除。' });
    }
    const rawPhotoId = req.body?.photoId;
    let image = '';

    try {
      if (rawPhotoId !== null && rawPhotoId !== undefined && rawPhotoId !== '') {
        const photoId = Number(rawPhotoId);
        if (!Number.isInteger(photoId) || photoId <= 0) {
          return res.status(400).json({ message: '照片编号不正确。' });
        }
        const photo = await pool.query(
          'SELECT id FROM project_photos WHERE id = $1 AND project_id = $2',
          [photoId, projectId]
        );
        if (!photo.rows.length) return res.status(404).json({ message: '没有找到这张照片。' });
        image = photoCoverPath(projectId, photoId);
      }

      const { rows } = await pool.query(
        'UPDATE projects SET image = $1, updated_at = NOW() WHERE id = $2 RETURNING *',
        [image, projectId]
      );
      if (!rows.length) {
        return res.status(404).json({ message: '没有找到这个项目，可能已被删除。' });
      }
      return res.json({
        item: {
          ...projectResponse(rows[0]),
          photos: await listProjectPhotos(projectId)
        }
      });
    } catch {
      return res.status(500).json({ message: '设置封面失败，请稍后重试。' });
    }
  });

  // ----- 用户注册 -----
  app.post('/api/register', async (req, res) => {
    if (!rateLimitOrReject(req, res, 'register')) return;
    const username = cleanText(req.body?.username);
    const password = cleanText(req.body?.password);

    if (username.length < 3 || username.length > 24 || /[<>"'`\\/]/.test(username)) {
      return res.status(400).json({ message: '用户名长度需要在 3 到 24 个字符之间，且不能包含特殊符号。' });
    }

    if (password.length < 6 || password.length > 128) {
      return res.status(400).json({ message: '密码长度至少需要 6 个字符。' });
    }

    const { hash, salt } = hashPassword(password);

    try {
      const { rows } = await pool.query(
        `INSERT INTO users (username, password_hash, password_salt)
         VALUES ($1, $2, $3)
         RETURNING id, username, created_at`,
        [username, hash, salt]
      );

      return res.status(201).json({ message: '注册成功。', user: publicUser(rows[0]) });
    } catch (error) {
      if (String(error.message).includes('UNIQUE') || String(error.code) === '23505') {
        return res.status(409).json({ message: '该用户名已经被注册。' });
      }
      return res.status(500).json({ message: '注册失败，请稍后重试。' });
    }
  });

  // ----- 用户登录 -----
  app.post('/api/login', async (req, res) => {
    if (!rateLimitOrReject(req, res, 'login')) return;
    const username = cleanText(req.body?.username);
    const password = cleanText(req.body?.password);

    const { rows } = await pool.query('SELECT * FROM users WHERE username = $1', [username]);
    const user = rows[0];

    if (!user || !verifyPassword(password, user.password_hash, user.password_salt)) {
      return res.status(401).json({ message: '用户名或密码错误。' });
    }

    return res.json({
      message: '登录成功。',
      token: createToken(user),
      user: publicUser(user)
    });
  });

  // ----- 获取当前用户个人资料（需认证） -----
  app.get('/api/user/profile', authRequired, async (req, res) => {
    const { rows } = await pool.query(
      'SELECT id, username, nickname, avatar_url, created_at FROM users WHERE id = $1',
      [req.user.id]
    );
    if (rows.length === 0) return res.status(404).json({ message: '用户不存在。' });
    return res.json(publicUser(rows[0]));
  });

  // ----- 修改当前用户个人资料（需认证） -----
  app.patch('/api/user/profile', authRequired, async (req, res) => {
    const nickname = req.body?.nickname !== undefined ? cleanText(req.body.nickname) : undefined;
    const avatarUrl = req.body?.avatarUrl !== undefined ? cleanText(req.body.avatarUrl) : undefined;

    if (nickname !== undefined && (typeof nickname !== 'string' || nickname.length < 1 || nickname.length > 24)) {
      return res.status(400).json({ message: '昵称长度需要在 1 到 24 个字符之间。' });
    }
    if (avatarUrl !== undefined) {
      if (typeof avatarUrl !== 'string' || avatarUrl.length > 512) {
        return res.status(400).json({ message: '头像 URL 长度不能超过 512 个字符。' });
      }
      if (avatarUrl) {
        try {
          const parsed = new URL(avatarUrl);
          if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
            return res.status(400).json({ message: '头像 URL 仅支持 http/https。' });
          }
        } catch {
          return res.status(400).json({ message: '头像 URL 格式不正确。' });
        }
      }
    }

    const setClauses = [];
    const params = [];
    let idx = 1;

    if (nickname !== undefined) {
      setClauses.push(`nickname = $${idx++}`);
      params.push(nickname || null);
    }
    if (avatarUrl !== undefined) {
      setClauses.push(`avatar_url = $${idx++}`);
      params.push(avatarUrl || null);
    }

    if (setClauses.length === 0) {
      return res.status(400).json({ message: '没有需要修改的字段。' });
    }

    params.push(req.user.id);
    const { rows } = await pool.query(
      `UPDATE users SET ${setClauses.join(', ')} WHERE id = $${idx}
       RETURNING id, username, nickname, avatar_url, created_at`,
      params
    );

    return res.json(publicUser(rows[0]));
  });

  // ----- 查看公开用户个人资料（公开） -----
  app.get('/api/users/:id/profile', async (req, res) => {
    const userId = Number(req.params.id);
    if (!Number.isFinite(userId)) return res.status(400).json({ message: '无效的用户 ID。' });

    const { rows } = await pool.query(
      'SELECT id, username, nickname, avatar_url, created_at FROM users WHERE id = $1',
      [userId]
    );
    if (rows.length === 0) return res.status(404).json({ message: '用户不存在。' });
    return res.json(publicUser(rows[0]));
  });

  // ----- 获取帖子列表 -----
  app.get('/api/posts', async (req, res) => {
    const { limit, offset } = parsePagination(req.query);
    const [postsResult, totalResult] = await Promise.all([
      pool.query(`
        SELECT posts.id, posts.title, posts.content,
               posts.created_at, posts.updated_at,
               users.username AS author
        FROM posts
        JOIN users ON users.id = posts.user_id
        ORDER BY posts.created_at DESC, posts.id DESC
        LIMIT $1 OFFSET $2
      `, [limit, offset]),
      pool.query('SELECT COUNT(*)::int AS count FROM posts')
    ]);

    res.json({
      items: postsResult.rows.map((row) => postResponse(row, { summarize: true })),
      total: totalResult.rows[0].count,
      limit,
      offset
    });
  });

  // ----- 获取单篇帖子 -----
  app.get('/api/posts/:id', async (req, res) => {
    const { rows } = await pool.query(`
      SELECT posts.id, posts.title, posts.content,
             posts.created_at, posts.updated_at,
             users.username AS author
      FROM posts
      JOIN users ON users.id = posts.user_id
      WHERE posts.id = $1
    `, [req.params.id]);

    if (rows.length === 0) return res.status(404).json({ message: '没有找到这篇帖子。' });
    return res.json(postResponse(rows[0]));
  });

  // ----- 创建帖子 -----
  app.post('/api/posts', authRequired, async (req, res) => {
    if (!rateLimitOrReject(req, res, 'create-post')) return;
    const title = cleanText(req.body?.title);
    const content = cleanText(req.body?.content);

    if (!title || !content) {
      return res.status(400).json({ message: '标题和内容都不能为空。' });
    }

    if (title.length > MAX_POST_TITLE_LENGTH) {
      return res.status(400).json({ message: `标题过长，最多 ${MAX_POST_TITLE_LENGTH} 个字符。` });
    }
    if (content.length > MAX_POST_CONTENT_LENGTH) {
      return res.status(400).json({
        message: '内容过长。请减少图片数量或使用更小的图片后再试。'
      });
    }

    const { rows } = await pool.query(`
      INSERT INTO posts (user_id, title, content)
      VALUES ($1, $2, $3)
      RETURNING id, title, content, created_at, updated_at
    `, [req.user.id, title, content]);

    const post = rows[0];
    post.author = req.user.username;

    return res.status(201).json(postResponse(post));
  });

  // ----- 修改帖子 -----
  app.patch('/api/posts/:id', authRequired, async (req, res) => {
    const postId = Number(req.params.id);
    const allowed = await ownsPost(pool, postId, req.user.id);
    if (allowed === null) return res.status(404).json({ message: '没有找到这篇帖子。' });
    if (!allowed) return res.status(403).json({ message: '只能修改自己发布的帖子。' });

    const title = cleanText(req.body?.title);
    const content = cleanText(req.body?.content);

    if (!title || !content) return res.status(400).json({ message: '标题和内容都不能为空。' });
    if (title.length > MAX_POST_TITLE_LENGTH) {
      return res.status(400).json({ message: `标题过长，最多 ${MAX_POST_TITLE_LENGTH} 个字符。` });
    }
    if (content.length > MAX_POST_CONTENT_LENGTH) {
      return res.status(400).json({ message: '内容过长。请减少图片数量或使用更小的图片后再试。' });
    }

    const { rows } = await pool.query(`
      UPDATE posts
      SET title = $1, content = $2, updated_at = NOW()
      WHERE id = $3
      RETURNING id, title, content, created_at, updated_at
    `, [title, content, postId]);

    const post = rows[0];
    post.author = req.user.username;

    return res.json(postResponse(post));
  });

  // ----- 删除帖子 -----
  app.delete('/api/posts/:id', authRequired, async (req, res) => {
    const postId = Number(req.params.id);
    const allowed = await ownsPost(pool, postId, req.user.id);
    if (allowed === null) return res.status(404).json({ message: '没有找到这篇帖子。' });
    if (!allowed) return res.status(403).json({ message: '只能删除自己发布的帖子。' });

    const { rowCount } = await pool.query('DELETE FROM posts WHERE id = $1', [postId]);
    if (rowCount === 0) return res.status(404).json({ message: '没有找到这篇帖子。' });
    return res.status(204).end();
  });

  // ----- 获取留言列表 -----
  app.get('/api/messages', async (req, res) => {
    const { limit, offset } = parsePagination(req.query);
    const [messagesResult, totalResult] = await Promise.all([
      pool.query(`
        SELECT id, name, content, created_at
        FROM messages
        WHERE approved = 1
        ORDER BY created_at DESC, id DESC
        LIMIT $1 OFFSET $2
      `, [limit, offset]),
      pool.query("SELECT COUNT(*)::int AS count FROM messages WHERE approved = 1")
    ]);

    res.json({
      items: messagesResult.rows.map(messageResponse),
      total: totalResult.rows[0].count,
      limit,
      offset
    });
  });

  // ----- 创建留言（无需登录） -----
  app.post('/api/messages', async (req, res) => {
    if (!rateLimitOrReject(req, res, 'create-message')) return;
    const name = cleanText(req.body?.name) || '匿名朋友';
    const content = cleanText(req.body?.content);
    const website = cleanText(req.body?.website);

    if (website) return res.status(400).json({ message: '提交失败，请稍后再试。' });
    if (!content) return res.status(400).json({ message: '留言内容不能为空。' });
    if (name.length > 24 || content.length > 5000) return res.status(400).json({ message: '昵称或留言内容过长。' });

    const { rows } = await pool.query(`
      INSERT INTO messages (name, content)
      VALUES ($1, $2)
      RETURNING id, name, content, created_at
    `, [name, content]);

    return res.status(201).json({ message: '留言成功。', item: messageResponse(rows[0]) });
  });

  // ----- 删除留言（仅站长） -----
  app.delete('/api/messages/:id', authRequired, async (req, res) => {
    let admin = false;
    try {
      admin = await isSiteAdmin(pool, req.user);
    } catch {
      return res.status(500).json({ message: '鉴权失败，请稍后重试。' });
    }
    if (!admin) {
      return res.status(403).json({ message: '只有站长可以删除留言。' });
    }
    const { rowCount } = await pool.query('DELETE FROM messages WHERE id = $1', [req.params.id]);
    if (rowCount === 0) return res.status(404).json({ message: '没有找到这条留言。' });
    return res.status(204).end();
  });

  // ----- SPA fallback -----
  app.get('*splat', (req, res) => {
    res.sendFile(join(publicDir, 'index.html'));
  });

  return app;
}
