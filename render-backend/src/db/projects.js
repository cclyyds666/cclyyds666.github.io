import fs from 'node:fs/promises';

export const PROJECT_ACCENTS = ['teal', 'rose', 'violet', 'gold'];
export const MAX_PROJECT_DETAIL_LENGTH = 30_000;
export const MAX_PROJECT_TAGS = 12;

export const MAX_PROJECT_PHOTOS = 36;
export const MAX_PHOTO_BYTES = 1_500_000;
export const MAX_PHOTO_THUMB_BYTES = 300_000;
export const MAX_PHOTO_CAPTION_LENGTH = 120;
export const MAX_PHOTO_ALT_LENGTH = 120;
export const MAX_PHOTO_DIMENSION = 20_000;

const PHOTO_DATA_URL_PATTERN = /^data:image\/([a-z0-9.+-]+);base64,([a-z0-9+/=]+)$/i;
const ALLOWED_PHOTO_MIMES = ['image/jpeg', 'image/png', 'image/webp'];

function cleanText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function isHttpUrl(value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function isSafeImageRef(value) {
  if (!value) return true;
  if (isHttpUrl(value)) return true;
  if (value.length > 512) return false;
  if (value.includes('..') || value.includes('\\') || value.includes('//')) return false;
  // 允许仓库内的相对路径（如 image/cover.jpg）以及后台选用的站内照片（/api/projects/...）
  return /^[A-Za-z0-9_/][A-Za-z0-9_\-./]*$/.test(value);
}

export function detectImageMime(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return '';
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return 'image/png';
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF'
    && buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return '';
}

function decodePhotoDataUrl(value, maxBytes, label) {
  if (typeof value !== 'string' || !value.trim()) {
    return { error: `${label}不能为空。` };
  }
  const raw = value.trim().replace(/\s+/g, '');
  // base64 编码后体积约为原始字节的 4/3，提前拦截超大内容
  if (raw.length > Math.ceil(maxBytes * 1.4) + 64) {
    return { error: `${label}太大了，请压缩后再上传（单张上限 ${Math.round(maxBytes / 1024)} KB）。` };
  }
  const match = PHOTO_DATA_URL_PATTERN.exec(raw);
  if (!match) {
    return { error: `${label}格式不正确，仅支持 JPG / PNG / WebP 图片。` };
  }
  const buffer = Buffer.from(match[2], 'base64');
  if (!buffer.length) return { error: `${label}内容为空。` };
  if (buffer.length > maxBytes) {
    return { error: `${label}太大了，请压缩后再上传（单张上限 ${Math.round(maxBytes / 1024)} KB）。` };
  }
  const mime = detectImageMime(buffer);
  if (!ALLOWED_PHOTO_MIMES.includes(mime)) {
    return { error: `${label}不是有效的 JPG / PNG / WebP 图片。` };
  }
  return { value: { mime, buffer } };
}

/**
 * 校验并整理后台上传的项目照片（支持主图 + 可选缩略图）。
 * @returns {{ error: string } | { value: object }}
 */
export function parsePhotoUploadPayload(body = {}) {
  const main = decodePhotoDataUrl(body.image, MAX_PHOTO_BYTES, '照片');
  if (main.error) return { error: main.error };

  let thumb = { value: null };
  if (body.thumb !== undefined && body.thumb !== null && String(body.thumb).trim() !== '') {
    thumb = decodePhotoDataUrl(body.thumb, MAX_PHOTO_THUMB_BYTES, '缩略图');
    if (thumb.error) return { error: thumb.error };
  }

  const caption = cleanText(body.caption);
  if (caption.length > MAX_PHOTO_CAPTION_LENGTH) {
    return { error: `照片说明最多 ${MAX_PHOTO_CAPTION_LENGTH} 个字符。` };
  }

  const alt = cleanText(body.alt);
  if (alt.length > MAX_PHOTO_ALT_LENGTH) {
    return { error: `照片替代文字最多 ${MAX_PHOTO_ALT_LENGTH} 个字符。` };
  }

  const toDimension = (value) => {
    const num = Number(value);
    if (!Number.isFinite(num) || num <= 0) return 0;
    return Math.min(Math.trunc(num), MAX_PHOTO_DIMENSION);
  };

  return {
    value: {
      caption,
      alt,
      mime: main.value.mime,
      data: main.value.buffer,
      thumbMime: thumb.value ? thumb.value.mime : main.value.mime,
      thumbData: thumb.value ? thumb.value.buffer : null,
      width: toDimension(body.width),
      height: toDimension(body.height)
    }
  };
}

/**
 * 校验照片说明更新（PATCH），允许只提交部分字段。
 */
export function parsePhotoUpdatePayload(body = {}) {
  const value = {};
  if (body.caption !== undefined) {
    const caption = cleanText(body.caption);
    if (caption.length > MAX_PHOTO_CAPTION_LENGTH) {
      return { error: `照片说明最多 ${MAX_PHOTO_CAPTION_LENGTH} 个字符。` };
    }
    value.caption = caption;
  }
  if (body.alt !== undefined) {
    const alt = cleanText(body.alt);
    if (alt.length > MAX_PHOTO_ALT_LENGTH) {
      return { error: `照片替代文字最多 ${MAX_PHOTO_ALT_LENGTH} 个字符。` };
    }
    value.alt = alt;
  }
  if (value.caption === undefined && value.alt === undefined) {
    return { error: '没有需要修改的内容。' };
  }
  return { value };
}

export function photoCoverPath(projectId, photoId) {
  return `/api/projects/${encodeURIComponent(projectId)}/photos/${photoId}`;
}

export function photoResponse(row) {
  const base = photoCoverPath(row.project_id, row.id);
  return {
    id: row.id,
    caption: row.caption || '',
    alt: row.alt || '',
    width: Number.isFinite(Number(row.width)) ? Number(row.width) : 0,
    height: Number.isFinite(Number(row.height)) ? Number(row.height) : 0,
    sortOrder: Number.isFinite(Number(row.sort_order)) ? Number(row.sort_order) : 0,
    url: base,
    thumbUrl: `${base}?size=thumb`,
    createdAt: row.created_at || null
  };
}

export function normalizeProjectId(value) {
  return cleanText(value).toLowerCase();
}

export function isValidProjectId(id) {
  return /^[a-z0-9][a-z0-9-]{1,39}$/.test(id);
}

export function projectResponse(row) {
  let tags = row.tags;
  if (typeof tags === 'string') {
    try {
      tags = JSON.parse(tags);
    } catch {
      tags = [];
    }
  }

  return {
    id: row.id,
    title: row.title,
    glyph: row.glyph || '',
    accent: PROJECT_ACCENTS.includes(row.accent) ? row.accent : 'teal',
    featured: Boolean(row.featured),
    status: row.status || '',
    year: row.year || '',
    summary: row.summary || '',
    tags: Array.isArray(tags) ? tags.filter((tag) => typeof tag === 'string') : [],
    link: row.link || '',
    repo: row.repo || '',
    image: row.image || '',
    detail: row.detail || '',
    sortOrder: Number.isInteger(row.sort_order) ? row.sort_order : 0,
    updatedAt: row.updated_at || null
  };
}

/**
 * 校验并整理管理后台提交的项目数据。
 * @returns {{ error: string } | { value: object }}
 */
export function parseProjectPayload(body = {}) {
  const title = cleanText(body.title);
  if (!title) return { error: '项目名称不能为空。' };
  if (title.length > 80) return { error: '项目名称最多 80 个字符。' };

  const glyph = cleanText(body.glyph);
  if (glyph.length > 6) return { error: '封面大字最多 6 个字符。' };

  const accentRaw = cleanText(body.accent).toLowerCase();
  const accent = PROJECT_ACCENTS.includes(accentRaw) ? accentRaw : 'teal';

  const status = cleanText(body.status);
  if (status.length > 24) return { error: '状态文字最多 24 个字符。' };

  const year = cleanText(body.year);
  if (year.length > 12) return { error: '年份最多 12 个字符。' };

  const summary = cleanText(body.summary);
  if (summary.length > 600) return { error: '简介最多 600 个字符。' };

  const detail = cleanText(body.detail);
  if (detail.length > MAX_PROJECT_DETAIL_LENGTH) {
    return { error: `详细介绍最多 ${MAX_PROJECT_DETAIL_LENGTH} 个字符。` };
  }

  if (body.tags !== undefined && !Array.isArray(body.tags)) {
    return { error: '标签格式不正确。' };
  }
  const tags = (body.tags || [])
    .map((tag) => cleanText(tag))
    .filter(Boolean);
  if (tags.length > MAX_PROJECT_TAGS) {
    return { error: `标签最多 ${MAX_PROJECT_TAGS} 个。` };
  }
  if (tags.some((tag) => tag.length > 24)) {
    return { error: '单个标签最多 24 个字符。' };
  }

  const link = cleanText(body.link);
  if (link && (!isHttpUrl(link) || link.length > 512)) {
    return { error: '项目链接需要是有效的 http/https 地址。' };
  }

  const repo = cleanText(body.repo);
  if (repo && (!isHttpUrl(repo) || repo.length > 512)) {
    return { error: '源码链接需要是有效的 http/https 地址。' };
  }

  const image = cleanText(body.image);
  if (image.length > 512 || !isSafeImageRef(image)) {
    return { error: '封面图需要是 http/https 地址或站内相对路径（如 image/cover.jpg）。' };
  }

  const sortOrderRaw = Number(body.sortOrder);
  const sortOrder = Number.isFinite(sortOrderRaw) ? Math.min(Math.max(Math.trunc(sortOrderRaw), 0), 9999) : 0;

  return {
    value: {
      title,
      glyph,
      accent,
      featured: Boolean(body.featured),
      status,
      year,
      summary,
      tags,
      link,
      repo,
      image,
      detail,
      sort_order: sortOrder
    }
  };
}

/**
 * 首次启动时用 public/projects.json 初始化 projects 表（表内已有数据则跳过）。
 * @returns {Promise<number>} 新插入的项目数量
 */
export async function seedProjects(pool, projectFilePath) {
  const { rows } = await pool.query('SELECT COUNT(*)::int AS count FROM projects');
  if (rows[0]?.count > 0) return 0;

  let data;
  try {
    data = JSON.parse(await fs.readFile(projectFilePath, 'utf8'));
  } catch {
    return 0;
  }

  const items = Array.isArray(data) ? data : (Array.isArray(data.items) ? data.items : []);
  let inserted = 0;
  let order = 0;

  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const id = normalizeProjectId(item.id);
    if (!isValidProjectId(id)) continue;
    const parsed = parseProjectPayload(item);
    if (parsed.error) continue;

    const v = parsed.value;
    const { rowCount } = await pool.query(
      `INSERT INTO projects
         (id, title, glyph, accent, featured, status, year, summary, tags, link, repo, image, detail, sort_order)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12, $13, $14)
       ON CONFLICT (id) DO NOTHING`,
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
        Number.isInteger(item.sortOrder) ? item.sortOrder : order
      ]
    );
    inserted += rowCount || 0;
    order += 1;
  }

  return inserted;
}
