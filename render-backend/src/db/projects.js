import fs from 'node:fs/promises';

export const PROJECT_ACCENTS = ['teal', 'rose', 'violet', 'gold'];
export const MAX_PROJECT_DETAIL_LENGTH = 30_000;
export const MAX_PROJECT_TAGS = 12;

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
  // 允许仓库内的相对路径，例如 image/cover.jpg
  return /^[A-Za-z0-9_][A-Za-z0-9_\-./]*$/.test(value) && !value.includes('..');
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
