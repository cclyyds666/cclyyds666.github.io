import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp, resetDailyQuoteCacheForTest } from '../src/app.js';

function createTestDb() {
  const state = {
    users: [],
    posts: [],
    messages: [],
    visits: [],
    projects: [],
    photos: [],
    nextUserId: 1,
    nextPostId: 1,
    nextMessageId: 1,
    nextVisitId: 1,
    nextPhotoId: 1,
  };
  const copy = (value) => JSON.parse(JSON.stringify(value));
  const photoMeta = (photo) => ({
    id: photo.id,
    project_id: photo.project_id,
    caption: photo.caption,
    alt: photo.alt,
    width: photo.width,
    height: photo.height,
    sort_order: photo.sort_order,
    created_at: photo.created_at,
  });
  const withAuthor = (post) => ({
    ...post,
    author: state.users.find((user) => user.id === post.user_id)?.username,
  });

  return {
    state,
    pool: {
      async query(sql, params = []) {
        const text = sql.replace(/\s+/g, ' ').trim().toLowerCase();

        if (text === 'select 1') return { rows: [{}] };
        if (text.startsWith('insert into users')) {
          const [username, passwordHash, passwordSalt] = params;
          if (state.users.some((user) => user.username === username)) {
            const error = new Error('duplicate username');
            error.code = '23505';
            throw error;
          }
          const row = {
            id: state.nextUserId++,
            username,
            password_hash: passwordHash,
            password_salt: passwordSalt,
            nickname: null,
            avatar_url: null,
            created_at: new Date().toISOString(),
          };
          state.users.push(row);
          return { rows: [copy(row)] };
        }
        if (text.startsWith('select * from users where username')) {
          return { rows: copy(state.users.filter((user) => user.username === params[0])) };
        }
        if (text.startsWith('select id, username, nickname, avatar_url, created_at from users where id')) {
          return { rows: copy(state.users.filter((user) => user.id === params[0])) };
        }
        if (text.startsWith('update users set')) {
          const user = state.users.find((item) => item.id === params[params.length - 1]);
          if (!user) return { rows: [] };
          if (text.includes('nickname')) user.nickname = params[0];
          if (text.includes('avatar_url')) user.avatar_url = params[text.includes('nickname') ? 1 : 0];
          return { rows: [copy(user)] };
        }
        if (text.startsWith('insert into posts')) {
          const [userId, title, content] = params;
          const row = {
            id: state.nextPostId++,
            user_id: userId,
            title,
            content,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          };
          state.posts.push(row);
          return { rows: [copy(row)] };
        }
        if (text.startsWith('select user_id from posts where id')) {
          const post = state.posts.find((item) => item.id === Number(params[0]));
          return { rows: post ? [{ user_id: post.user_id }] : [] };
        }
        if (text.startsWith('select posts.id')) {
          const rows = state.posts.map(withAuthor).sort((a, b) => b.id - a.id);
          if (text.includes('where posts.id')) {
            return { rows: copy(rows.filter((post) => post.id === Number(params[0]))) };
          }
          return { rows: copy(rows.slice(params[1], params[1] + params[0])) };
        }
        if (text === 'select count(*)::int as count from posts') {
          return { rows: [{ count: state.posts.length }] };
        }
        if (text.startsWith('update posts')) {
          const [title, content, id] = params;
          const post = state.posts.find((item) => item.id === Number(id));
          if (!post) return { rows: [] };
          post.title = title;
          post.content = content;
          post.updated_at = new Date().toISOString();
          return { rows: [copy(post)] };
        }
        if (text.startsWith('delete from posts')) {
          const before = state.posts.length;
          state.posts = state.posts.filter((post) => post.id !== Number(params[0]));
          return { rowCount: before - state.posts.length };
        }
        if (text.startsWith('insert into messages')) {
          const [name, content] = params;
          const row = {
            id: state.nextMessageId++,
            name,
            content,
            approved: 1,
            created_at: new Date().toISOString(),
          };
          state.messages.push(row);
          return { rows: [copy(row)] };
        }
        if (text.startsWith('select id, name, content, created_at from messages')) {
          return { rows: copy(state.messages.filter((message) => message.approved === 1).sort((a, b) => b.id - a.id).slice(params[1], params[1] + params[0])) };
        }
        if (text === 'select count(*)::int as count from messages where approved = 1') {
          return { rows: [{ count: state.messages.filter((message) => message.approved === 1).length }] };
        }
        if (text.startsWith('delete from messages')) {
          const before = state.messages.length;
          state.messages = state.messages.filter((message) => message.id !== Number(params[0]));
          return { rowCount: before - state.messages.length };
        }
        if (text.startsWith('insert into visits')) {
          state.visits.push({ id: state.nextVisitId++, ip_hash: params[0], path: params[1] });
          return { rows: [] };
        }
        if (text === 'select count(*)::int as count from visits') {
          return { rows: [{ count: state.visits.length }] };
        }
        if (text.startsWith('select id from users order by id asc limit 1')) {
          const first = [...state.users].sort((a, b) => a.id - b.id)[0];
          return { rows: first ? [{ id: first.id }] : [] };
        }
        if (text === 'select count(*)::int as count from projects') {
          return { rows: [{ count: state.projects.length }] };
        }
        if (text.startsWith('select * from projects order by')) {
          const sorted = [...state.projects].sort((a, b) => (a.sort_order - b.sort_order) || a.id.localeCompare(b.id));
          return { rows: copy(sorted) };
        }
        if (text.startsWith('insert into projects')) {
          const [id, title, glyph, accent, featured, status, year, summary, tags, link, repo, image, detail, sortOrder, portfolio, role, imageAlt] = params;
          if (state.projects.some((project) => project.id === id)) {
            const error = new Error('duplicate key value violates unique constraint');
            error.code = '23505';
            throw error;
          }
          const row = {
            id,
            title,
            portfolio,
            role,
            image_alt: imageAlt,
            glyph,
            accent,
            featured: Boolean(featured),
            status,
            year,
            summary,
            tags: JSON.parse(tags || '[]'),
            link,
            repo,
            image,
            detail,
            sort_order: Number(sortOrder) || 0,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          };
          state.projects.push(row);
          return { rows: [copy(row)] };
        }
        if (text.startsWith("update projects set image = $1, image_alt = '', updated_at = now() where id = $2 and image = $3")) {
          const project = state.projects.find((item) => item.id === params[1] && item.image === params[2]);
          if (project) {
            project.image = params[0];
            project.image_alt = '';
            project.updated_at = new Date().toISOString();
          }
          return { rowCount: project ? 1 : 0 };
        }
        if (text.startsWith("update projects set image = $1, image_alt = '', updated_at = now() where id = $2 returning *")) {
          const project = state.projects.find((item) => item.id === params[1]);
          if (!project) return { rows: [] };
          project.image = params[0];
          project.image_alt = '';
          project.updated_at = new Date().toISOString();
          return { rows: [copy(project)] };
        }
        if (text.startsWith('update projects set')) {
          if (text.startsWith('update projects set image = $1')) {
            throw new Error(`Unhandled image update: ${sql}`);
          }
          const row = state.projects.find((project) => project.id === params[13]);
          if (!row) return { rows: [] };
          const [title, glyph, accent, featured, status, year, summary, tags, link, repo, image, detail, sortOrder] = params;
          Object.assign(row, {
            title,
            portfolio: params[14] ?? row.portfolio,
            role: params[15] ?? row.role,
            image_alt: params[16] ?? (image === row.image ? row.image_alt : ''),
            glyph,
            accent,
            featured: Boolean(featured),
            status,
            year,
            summary,
            tags: JSON.parse(tags || '[]'),
            link,
            repo,
            image,
            detail,
            sort_order: Number(sortOrder) || 0,
            updated_at: new Date().toISOString(),
          });
          return { rows: [copy(row)] };
        }
        if (text.startsWith('delete from projects where id')) {
          const before = state.projects.length;
          state.projects = state.projects.filter((project) => project.id !== params[0]);
          state.photos = state.photos.filter((photo) => photo.project_id !== params[0]);
          return { rowCount: before - state.projects.length };
        }
        if (text.startsWith('select id from projects where id')) {
          const project = state.projects.find((item) => item.id === params[0]);
          return { rows: project ? [{ id: project.id }] : [] };
        }
        if (text.startsWith('select id, project_id, caption, alt, width, height, sort_order, created_at from project_photos')) {
          if (text.includes('where project_id = $1')) {
            const rows = state.photos
              .filter((photo) => photo.project_id === params[0])
              .sort((a, b) => (a.sort_order - b.sort_order) || (a.id - b.id))
              .map(photoMeta);
            return { rows: copy(rows) };
          }
          const rows = [...state.photos]
            .sort((a, b) => a.project_id.localeCompare(b.project_id) || (a.sort_order - b.sort_order) || (a.id - b.id))
            .map(photoMeta);
          return { rows: copy(rows) };
        }
        if (text.startsWith('select mime, data, thumb_mime, thumb_data from project_photos where id = $1 and project_id = $2')) {
          const photo = state.photos.find((item) => item.id === Number(params[0]) && item.project_id === params[1]);
          return {
            rows: photo
              ? [{
                  mime: photo.mime,
                  data: Buffer.from(photo.data),
                  thumb_mime: photo.thumb_mime,
                  thumb_data: photo.thumb_data ? Buffer.from(photo.thumb_data) : null,
                }]
              : [],
          };
        }
        if (text === 'select count(*)::int as count from project_photos where project_id = $1') {
          return { rows: [{ count: state.photos.filter((photo) => photo.project_id === params[0]).length }] };
        }
        if (text.startsWith('select coalesce(max(sort_order), -1)::int as max from project_photos where project_id = $1')) {
          const orders = state.photos.filter((photo) => photo.project_id === params[0]).map((photo) => photo.sort_order);
          return { rows: [{ max: orders.length ? Math.max(...orders) : -1 }] };
        }
        if (text.startsWith('insert into project_photos')) {
          const [projectId, caption, alt, mime, data, thumbMime, thumbData, width, height, sortOrder] = params;
          const row = {
            id: state.nextPhotoId++,
            project_id: projectId,
            caption,
            alt,
            mime,
            data: Buffer.from(data),
            thumb_mime: thumbMime,
            thumb_data: thumbData ? Buffer.from(thumbData) : null,
            width,
            height,
            sort_order: Number(sortOrder) || 0,
            created_at: new Date().toISOString(),
          };
          state.photos.push(row);
          return { rows: [photoMeta(row)] };
        }
        if (text.startsWith('select id from project_photos where project_id = $1')) {
          return {
            rows: state.photos.filter((photo) => photo.project_id === params[0]).map((photo) => ({ id: photo.id })),
          };
        }
        if (text.startsWith('select id from project_photos where id = $1 and project_id = $2')) {
          const photo = state.photos.find((item) => item.id === Number(params[0]) && item.project_id === params[1]);
          return { rows: photo ? [{ id: photo.id }] : [] };
        }
        if (text.startsWith('update project_photos set sort_order = $1 where id = $2 and project_id = $3')) {
          const photo = state.photos.find((item) => item.id === Number(params[1]) && item.project_id === params[2]);
          if (photo) photo.sort_order = Number(params[0]);
          return { rowCount: photo ? 1 : 0 };
        }
        if (text.startsWith('update project_photos set caption = coalesce($1, caption), alt = coalesce($2, alt) where id = $3 and project_id = $4')) {
          const photo = state.photos.find((item) => item.id === Number(params[2]) && item.project_id === params[3]);
          if (!photo) return { rows: [] };
          if (params[0] !== null) photo.caption = params[0];
          if (params[1] !== null) photo.alt = params[1];
          return { rows: [photoMeta(photo)] };
        }
        if (text.startsWith('delete from project_photos where id = $1 and project_id = $2')) {
          const before = state.photos.length;
          state.photos = state.photos.filter((photo) => !(photo.id === Number(params[0]) && photo.project_id === params[1]));
          const deleted = before - state.photos.length;
          return { rows: deleted ? [{ id: Number(params[0]) }] : [], rowCount: deleted };
        }
        if (text.startsWith('update projects set image = $1, updated_at = now() where id = $2 and image = $3')) {
          const project = state.projects.find((item) => item.id === params[1] && item.image === params[2]);
          if (project) {
            project.image = params[0];
            project.updated_at = new Date().toISOString();
          }
          return { rowCount: project ? 1 : 0 };
        }
        if (text.startsWith('update projects set image = $1, updated_at = now() where id = $2 returning *')) {
          const project = state.projects.find((item) => item.id === params[1]);
          if (!project) return { rows: [] };
          project.image = params[0];
          project.updated_at = new Date().toISOString();
          return { rows: [copy(project)] };
        }

        throw new Error(`Unsupported test query: ${sql}`);
      },
    },
    close() {},
  };
}

async function createUserAndToken(app, username = 'tester') {
  await request(app)
    .post('/api/register')
    .send({ username, password: 'secret123' });

  const login = await request(app)
    .post('/api/login')
    .send({ username, password: 'secret123' });

  return login.body.token;
}

describe('personal site API', () => {
  let app;
  let db;

  beforeEach(() => {
    resetDailyQuoteCacheForTest();
    db = createTestDb();
    app = createApp({ db });
  });

  afterEach(() => {
    db.close();
  });

  it('serves the project blog homepage at the root', async () => {
    const res = await request(app).get('/');

    expect(res.status).toBe(200);
    expect(res.text).toContain('id="projectGrid"');
    expect(res.text).toContain('id="readerModal"');
    expect(res.text).toContain('id="galleryModal"');
    expect(res.text).toContain('id="portfolioGrid"');
    expect(res.text).not.toContain('projects.json');
    expect(res.text).toContain('href="homee.html"');
  });

  it('serves the full homepage at /homee.html', async () => {
    const res = await request(app).get('/homee.html');

    expect(res.status).toBe(200);
    expect(res.text).toContain('id="postSection"');
    expect(res.text).toContain('site-app.js');
    expect(res.text).toContain('initSiteApp');
  });

  it('returns health status', async () => {
    const res = await request(app).get('/api/health');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, service: 'personal-site-api', db: 'connected' });
  });

  it('caches a daily ai quote after the first generation', async () => {
    const originalFetch = global.fetch;
    const originalApiKey = process.env.AI_API_KEY;
    process.env.AI_API_KEY = 'test-key';
    let calls = 0;
    global.fetch = async (url, options) => {
      calls += 1;
      expect(url).toBe('https://apihub.agnes-ai.com/v1/chat/completions');
      expect(options.headers.Authorization).toBe('Bearer test-key');
      const body = JSON.parse(options.body);
      expect(body.model).toBe('agnes-1.5-flash');
      expect(body.messages[0].role).toBe('system');
      expect(body.messages[0].content).toContain('当前中国标准时间');
      expect(body.messages[1].content).toContain('今日签');
      return {
        ok: true,
        text: async () => JSON.stringify({ choices: [{ message: { content: '愿晨光替你收藏今天的温柔。' } }] })
      };
    };

    try {
      const first = await request(app).get('/api/ai/daily-quote');
      const second = await request(app).get('/api/ai/daily-quote');

      expect(first.status).toBe(200);
      expect(first.body.quote).toBe('愿晨光替你收藏今天的温柔。');
      expect(first.body.cached).toBe(false);
      expect(second.status).toBe(200);
      expect(second.body.quote).toBe('愿晨光替你收藏今天的温柔。');
      expect(second.body.cached).toBe(true);
      expect(calls).toBe(1);
    } finally {
      global.fetch = originalFetch;
      if (originalApiKey === undefined) delete process.env.AI_API_KEY;
      else process.env.AI_API_KEY = originalApiKey;
    }
  });

  it('proxies ai chat requests through the backend', async () => {
    const token = await createUserAndToken(app, 'ai-user');
    const originalFetch = global.fetch;
    const originalApiKey = process.env.AI_API_KEY;
    process.env.AI_API_KEY = 'test-key';
    global.fetch = async (url, options) => {
      expect(url).toBe('https://apihub.agnes-ai.com/v1/chat/completions');
      expect(options.headers.Authorization).toBe('Bearer test-key');
      const body = JSON.parse(options.body);
      expect(body.model).toBe('agnes-1.5-flash');
      expect(body.messages[0].role).toBe('system');
      expect(body.messages[0].content).toContain('当前中国标准时间');
      expect(body.messages[1]).toEqual({ role: 'user', content: 'hello' });
      return {
        ok: true,
        text: async () => JSON.stringify({ choices: [{ message: { content: '你好，世界。' } }] })
      };
    };

    try {
      const res = await request(app)
        .post('/api/ai/chat')
        .set('Authorization', `Bearer ${token}`)
        .send({ prompt: 'hello' });

      expect(res.status).toBe(200);
      expect(res.body.answer).toBe('你好，世界。');
    } finally {
      global.fetch = originalFetch;
      if (originalApiKey === undefined) delete process.env.AI_API_KEY;
      else process.env.AI_API_KEY = originalApiKey;
    }
  });

  it('registers a user, logs in, and creates a post', async () => {
    const register = await request(app)
      .post('/api/register')
      .send({ username: 'tester', password: 'secret123' });

    expect(register.status).toBe(201);
    expect(register.body.user.username).toBe('tester');

    const login = await request(app)
      .post('/api/login')
      .send({ username: 'tester', password: 'secret123' });

    expect(login.status).toBe(200);
    expect(login.body.token).toBeTruthy();

    const created = await request(app)
      .post('/api/posts')
      .set('Authorization', `Bearer ${login.body.token}`)
      .send({ title: '第一篇测试文章', content: '这里是一段测试内容。' });

    expect(created.status).toBe(201);
    expect(created.body.author).toBe('tester');

    const posts = await request(app).get('/api/posts');

    expect(posts.status).toBe(200);
    expect(posts.body.items).toHaveLength(1);
    expect(posts.body.total).toBe(1);
    expect(posts.body.items[0].title).toBe('第一篇测试文章');
  });

  it('rejects post creation without login token', async () => {
    const res = await request(app)
      .post('/api/posts')
      .send({ title: '未登录文章', content: '不应该成功。' });

    expect(res.status).toBe(401);
  });

  it('updates and deletes posts owned by the logged-in user', async () => {
    const token = await createUserAndToken(app);
    const created = await request(app)
      .post('/api/posts')
      .set('Authorization', `Bearer ${token}`)
      .send({ title: '旧标题', content: '旧内容' });

    const updated = await request(app)
      .patch(`/api/posts/${created.body.id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ title: '新标题', content: '新内容' });

    expect(updated.status).toBe(200);
    expect(updated.body.title).toBe('新标题');

    const detail = await request(app).get(`/api/posts/${created.body.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.content).toBe('新内容');

    const deleted = await request(app)
      .delete(`/api/posts/${created.body.id}`)
      .set('Authorization', `Bearer ${token}`);

    expect(deleted.status).toBe(204);

    const missing = await request(app).get(`/api/posts/${created.body.id}`);
    expect(missing.status).toBe(404);
  });

  it('blocks users from editing other users posts', async () => {
    const ownerToken = await createUserAndToken(app, 'owner');
    const otherToken = await createUserAndToken(app, 'other');
    const created = await request(app)
      .post('/api/posts')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ title: '别人的文章', content: '不能改' });

    const res = await request(app)
      .patch(`/api/posts/${created.body.id}`)
      .set('Authorization', `Bearer ${otherToken}`)
      .send({ title: '试图修改', content: '不应该成功' });

    expect(res.status).toBe(403);
  });

  it('creates and lists guestbook messages', async () => {
    const created = await request(app)
      .post('/api/messages')
      .send({ name: '访客', content: '网站很好看。' });

    expect(created.status).toBe(201);
    expect(created.body.item.name).toBe('访客');

    const messages = await request(app).get('/api/messages');

    expect(messages.status).toBe(200);
    expect(messages.body.items).toHaveLength(1);
    expect(messages.body.items[0].content).toBe('网站很好看。');
  });

  it('validates guestbook messages and honeypot submissions', async () => {
    const empty = await request(app)
      .post('/api/messages')
      .send({ name: '访客', content: '' });
    const bot = await request(app)
      .post('/api/messages')
      .send({ name: '访客', content: 'hello', website: 'https://spam.example' });

    expect(empty.status).toBe(400);
    expect(bot.status).toBe(400);
  });

  it('only allows the site admin to delete messages', async () => {
    const originalAdmin = process.env.ADMIN_USERNAME;
    process.env.ADMIN_USERNAME = 'site-admin';

    try {
      const userToken = await createUserAndToken(app, 'regular-user');
      const adminToken = await createUserAndToken(app, 'site-admin');
      const created = await request(app)
        .post('/api/messages')
        .send({ name: '访客', content: '请删除我。' });

      const forbidden = await request(app)
        .delete(`/api/messages/${created.body.item.id}`)
        .set('Authorization', `Bearer ${userToken}`);
      expect(forbidden.status).toBe(403);

      const deleted = await request(app)
        .delete(`/api/messages/${created.body.item.id}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(deleted.status).toBe(204);

      const messages = await request(app).get('/api/messages');
      expect(messages.body.items).toHaveLength(0);
    } finally {
      if (originalAdmin === undefined) delete process.env.ADMIN_USERNAME;
      else process.env.ADMIN_USERNAME = originalAdmin;
    }
  });

  it('accepts long post content with embedded image data', async () => {
    const token = await createUserAndToken(app, 'photo-user');
    const content = `你好\n\n![photo](data:image/jpeg;base64,${'A'.repeat(600_000)})`;

    const created = await request(app)
      .post('/api/posts')
      .set('Authorization', `Bearer ${token}`)
      .send({ title: '带图测试', content });

    expect(created.status).toBe(201);
    expect(created.body.content.length).toBeGreaterThan(600_000);
  });

  it('records visits and returns an updated total', async () => {
    const empty = await request(app).get('/api/visits/count');
    expect(empty.status).toBe(200);
    expect(empty.body.total).toBe(0);

    const created = await request(app)
      .post('/api/visit')
      .send({ path: '/love.html' });
    expect(created.status).toBe(200);
    expect(created.body.ok).toBe(true);
    expect(db.state.visits[0].path).toBe('/love.html');

    const counted = await request(app).get('/api/visits/count');
    expect(counted.status).toBe(200);
    expect(counted.body.total).toBe(1);
  });

  it('accepts text/plain visit payloads for legacy beacons', async () => {
    const created = await request(app)
      .post('/api/visit')
      .set('Content-Type', 'text/plain;charset=UTF-8')
      .send(JSON.stringify({ path: '/memory.html' }));

    expect(created.status).toBe(200);
    expect(db.state.visits[0].path).toBe('/memory.html');
  });

  it('rejects unsafe usernames and avatar URLs', async () => {
    const badUser = await request(app)
      .post('/api/register')
      .send({ username: 'ab<img>', password: 'secret123' });
    expect(badUser.status).toBe(400);

    const token = await createUserAndToken(app, 'safe_user');
    const badAvatar = await request(app)
      .patch('/api/user/profile')
      .set('Authorization', `Bearer ${token}`)
      .send({ avatarUrl: 'javascript:alert(1)' });
    expect(badAvatar.status).toBe(400);
  });


  it('summarizes list post content and strips embedded images', async () => {
    const token = await createUserAndToken(app, 'list-user');
    const content = `正文开头

![photo](data:image/jpeg;base64,${'B'.repeat(5000)})

结尾`;
    const created = await request(app)
      .post('/api/posts')
      .set('Authorization', `Bearer ${token}`)
      .send({ title: '列表瘦身', content });
    expect(created.status).toBe(201);

    const list = await request(app).get('/api/posts');
    expect(list.status).toBe(200);
    expect(list.body.items[0].content).toContain('[图片]');
    expect(list.body.items[0].content).not.toContain('base64,');
    expect(list.body.items[0].truncated).toBe(true);

    const detail = await request(app).get(`/api/posts/${created.body.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.content).toContain('base64,');
    expect(detail.body.truncated).toBe(false);
  });

  it('rejects overlong AI prompts', async () => {
    const token = await createUserAndToken(app, 'prompt-user');
    const res = await request(app)
      .post('/api/ai/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({ prompt: 'x'.repeat(5001) });

    expect(res.status).toBe(400);
  });

  it('does not expose AI baseUrl in config', async () => {
    const token = await createUserAndToken(app, 'cfg-user');
    const originalApiKey = process.env.AI_API_KEY;
    process.env.AI_API_KEY = 'test-key';
    try {
      const res = await request(app)
        .get('/api/ai/config')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.enabled).toBe(true);
      expect(res.body.baseUrl).toBeUndefined();
    } finally {
      if (originalApiKey === undefined) delete process.env.AI_API_KEY;
      else process.env.AI_API_KEY = originalApiKey;
    }
  });

  it('serves the hidden admin console without public links to it', async () => {
    const manage = await request(app).get('/manage/');

    expect(manage.status).toBe(200);
    expect(manage.text).toContain('noindex');
    expect(manage.text).toContain('id="loginForm"');
    expect(manage.text).toContain('id="photoDrop"');
    expect(manage.text).toContain('id="photoSection"');
    expect(manage.text).toContain('id="fSection"');
    expect(manage.text).toContain('id="fRole"');
    expect(manage.text).toContain('id="fImageAlt"');

    const home = await request(app).get('/');
    expect(home.text).not.toContain('/manage');
    expect(home.text).not.toContain('manage/index.html');

    const robots = await request(app).get('/robots.txt');
    expect(robots.status).toBe(200);
    expect(robots.text).toContain('Disallow: /manage/');
  });

  it('lets only the site admin manage projects via API', async () => {
    const originalAdmin = process.env.ADMIN_USERNAME;
    process.env.ADMIN_USERNAME = 'site-admin';

    try {
      const userToken = await createUserAndToken(app, 'visitor');
      const adminToken = await createUserAndToken(app, 'site-admin');

      const empty = await request(app).get('/api/projects');
      expect(empty.status).toBe(200);
      expect(empty.body.items).toHaveLength(0);

      const noAuth = await request(app).post('/api/admin/projects').send({ id: 'demo', title: '示例' });
      expect(noAuth.status).toBe(401);

      const denyList = await request(app)
        .get('/api/admin/projects')
        .set('Authorization', `Bearer ${userToken}`);
      expect(denyList.status).toBe(403);

      const denyCreate = await request(app)
        .post('/api/admin/projects')
        .set('Authorization', `Bearer ${userToken}`)
        .send({ id: 'demo', title: '示例' });
      expect(denyCreate.status).toBe(403);

      const badId = await request(app)
        .post('/api/admin/projects')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ id: 'Bad ID!', title: '示例' });
      expect(badId.status).toBe(400);

      const badLink = await request(app)
        .post('/api/admin/projects')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ id: 'demo', title: '示例', link: 'javascript:alert(1)' });
      expect(badLink.status).toBe(400);

      const created = await request(app)
        .post('/api/admin/projects')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          id: 'demo',
          title: '示例项目',
          portfolio: true,
          role: '视觉与通信',
          imageAlt: '数据流程示意图',
          glyph: '示',
          accent: 'rose',
          featured: true,
          status: '已上线',
          year: '2025.05 至 2026.11',
          summary: '一句话简介',
          tags: ['Node.js', 'Express'],
          link: 'https://example.com',
          repo: 'https://github.com/example/demo',
          image: '',
          detail: '## 项目详情',
          sortOrder: 2,
        });
      expect(created.status).toBe(201);
      expect(created.body.item.id).toBe('demo');
      expect(created.body.item.featured).toBe(true);
      expect(created.body.item.tags).toEqual(['Node.js', 'Express']);

      const duplicate = await request(app)
        .post('/api/admin/projects')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ id: 'demo', title: '重复项目' });
      expect(duplicate.status).toBe(409);

      const list = await request(app).get('/api/projects');
      expect(list.status).toBe(200);
      expect(list.body.items).toHaveLength(1);
      expect(list.body.items[0].detail).toBe('## 项目详情');
      expect(list.body.items[0]).toMatchObject({
        portfolio: true, role: '视觉与通信', imageAlt: '数据流程示意图', year: '2025.05 至 2026.11'
      });

      const updated = await request(app)
        .put('/api/admin/projects/demo')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ title: '更新后的项目', accent: 'violet', tags: ['AI'], sortOrder: 1 });
      expect(updated.status).toBe(200);
      expect(updated.body.item.title).toBe('更新后的项目');
      expect(updated.body.item.accent).toBe('violet');
      expect(updated.body.item.featured).toBe(false);
      expect(updated.body.item).toMatchObject({ portfolio: true, role: '视觉与通信' });

      const moved = await request(app)
        .put('/api/admin/projects/demo')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ title: '更新后的项目', portfolio: false, role: '', imageAlt: '', tags: ['Python', 'UART'] });
      expect(moved.body.item).toMatchObject({ portfolio: false, role: '', imageAlt: '', tags: ['Python', 'UART'] });

      const removed = await request(app)
        .delete('/api/admin/projects/demo')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(removed.status).toBe(204);

      const after = await request(app).get('/api/projects');
      expect(after.body.items).toHaveLength(0);
    } finally {
      if (originalAdmin === undefined) delete process.env.ADMIN_USERNAME;
      else process.env.ADMIN_USERNAME = originalAdmin;
    }
  });

  it('manages project photos with validation, ordering, cover and deletion', async () => {
    const originalAdmin = process.env.ADMIN_USERNAME;
    process.env.ADMIN_USERNAME = 'photo-admin';

    const pngDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lK3Q6wAAAABJRU5ErkJggg==';

    try {
      const visitorToken = await createUserAndToken(app, 'photo-visitor');
      const adminToken = await createUserAndToken(app, 'photo-admin');

      const createdProject = await request(app)
        .post('/api/admin/projects')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ id: 'gallery', title: '图集项目' });
      expect(createdProject.status).toBe(201);

      const denied = await request(app)
        .post('/api/admin/projects/gallery/photos')
        .set('Authorization', `Bearer ${visitorToken}`)
        .send({ image: pngDataUrl });
      expect(denied.status).toBe(403);

      const noAuth = await request(app)
        .post('/api/admin/projects/gallery/photos')
        .send({ image: pngDataUrl });
      expect(noAuth.status).toBe(401);

      const badFormat = await request(app)
        .post('/api/admin/projects/gallery/photos')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ image: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' });
      expect(badFormat.status).toBe(400);

      const fakeImage = await request(app)
        .post('/api/admin/projects/gallery/photos')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ image: 'data:image/png;base64,' + Buffer.from('definitely not a png').toString('base64') });
      expect(fakeImage.status).toBe(400);

      const first = await request(app)
        .post('/api/admin/projects/gallery/photos')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          image: pngDataUrl,
          thumb: pngDataUrl,
          caption: '首页截图',
          alt: '首页',
          width: 1440,
          height: 900,
        });
      expect(first.status).toBe(201);
      const firstId = first.body.photo.id;
      expect(first.body.photo.url).toBe(`/api/projects/gallery/photos/${firstId}`);
      expect(first.body.photo.thumbUrl).toBe(`/api/projects/gallery/photos/${firstId}?size=thumb`);
      expect(first.body.photo.caption).toBe('首页截图');

      const second = await request(app)
        .post('/api/admin/projects/gallery/photos')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ image: pngDataUrl, caption: '后台截图' });
      expect(second.status).toBe(201);
      const secondId = second.body.photo.id;

      const listed = await request(app).get('/api/projects');
      expect(listed.body.items[0].photos).toHaveLength(2);
      expect(listed.body.items[0].photos.map((photo) => photo.caption)).toEqual(['首页截图', '后台截图']);

      const photoRes = await request(app).get(first.body.photo.url);
      expect(photoRes.status).toBe(200);
      expect(photoRes.headers['content-type']).toContain('image/png');
      expect(photoRes.headers['cache-control']).toContain('immutable');
      expect(photoRes.body.length).toBeGreaterThan(20);

      const thumbRes = await request(app).get(first.body.photo.thumbUrl);
      expect(thumbRes.status).toBe(200);
      expect(thumbRes.headers['content-type']).toContain('image/png');

      const missingPhoto = await request(app).get('/api/projects/gallery/photos/9999');
      expect(missingPhoto.status).toBe(404);

      const renamed = await request(app)
        .patch(`/api/admin/projects/gallery/photos/${secondId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ caption: '后台管理界面' });
      expect(renamed.status).toBe(200);
      expect(renamed.body.photo.caption).toBe('后台管理界面');

      const reordered = await request(app)
        .put('/api/admin/projects/gallery/photos/order')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ ids: [secondId, firstId] });
      expect(reordered.status).toBe(200);
      expect(reordered.body.items.map((photo) => photo.id)).toEqual([secondId, firstId]);

      const badOrder = await request(app)
        .put('/api/admin/projects/gallery/photos/order')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ ids: [firstId] });
      expect(badOrder.status).toBe(409);

      const cover = await request(app)
        .post('/api/admin/projects/gallery/cover')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ photoId: firstId });
      expect(cover.status).toBe(200);
      expect(cover.body.item.image).toBe(`/api/projects/gallery/photos/${firstId}`);

      const savedWithCover = await request(app)
        .put('/api/admin/projects/gallery')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ title: '图集项目', image: `/api/projects/gallery/photos/${firstId}` });
      expect(savedWithCover.status).toBe(200);
      expect(savedWithCover.body.item.image).toBe(`/api/projects/gallery/photos/${firstId}`);

      const clearedCover = await request(app)
        .post('/api/admin/projects/gallery/cover')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ photoId: null });
      expect(clearedCover.status).toBe(200);
      expect(clearedCover.body.item.image).toBe('');

      await request(app)
        .post('/api/admin/projects/gallery/cover')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ photoId: firstId });

      const removed = await request(app)
        .delete(`/api/admin/projects/gallery/photos/${firstId}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(removed.status).toBe(204);

      const after = await request(app).get('/api/projects');
      expect(after.body.items[0].photos).toHaveLength(1);
      expect(after.body.items[0].photos[0].id).toBe(secondId);
      expect(after.body.items[0].image).toBe('');
    } finally {
      if (originalAdmin === undefined) delete process.env.ADMIN_USERNAME;
      else process.env.ADMIN_USERNAME = originalAdmin;
    }
  });
});
