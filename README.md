# 陈同学的秘密花园

个人站点：GitHub Pages 静态前端 + Render Express API + Neon PostgreSQL。

## 目录

| 路径 | 用途 |
|---|---|
| `render-backend/` | **唯一运行时后端**（开发 / 测试 / 部署都看这里） |
| `render-backend/public/` | 前端页面与静态资源（Pages 部署源） |
| `render.yaml` | Render 服务配置 |
| `.github/workflows/pages.yml` | 推送 `render-backend/public/**` 时部署 Pages |
| `docs/project-plan.md` | 工程说明与维护记录 |
| `src/` | 已废弃的旧后端拷贝，请勿继续改 |

## 首页说明

- `render-backend/public/index.html` 是项目博客型首页，项目数据优先请求后端 `GET /api/projects`（存 `projects` 表，可在后台维护）；后端未唤醒或不可用时回退到本地 `render-backend/public/projects.json`。
- `render-backend/public/projects.json` 同时作为首次启动的数据种子：`projects` 表为空时自动导入，字段：`id/title/glyph/accent/featured/status/year/summary/tags/link/repo/image/detail/sortOrder`；`detail` 为可选 Markdown 正文，填了之后点击项目卡片会弹出项目大观，未填则卡片直接跳外链。
- 原完整主页（AI 助手、登录注册、发帖）保留在 `render-backend/public/homee.html`；首页页脚版权文字里的 `Ccl` 是隐藏入口，点击即可进入。
- 隐藏入口只是不显眼，GitHub Pages 为公开静态站，`homee.html` 仍可被直接访问。

## 项目管理后台

- 地址：`https://cclyyds666.github.io/manage`（本地 `http://localhost:3000/manage/`），全站所有页面都没有指向它的入口，并已用 `noindex` 与 `robots.txt` 禁止收录。
- 进入后需要**登录站长账号**才能增删改项目；普通注册用户打开只会看到 403 提示。
- 站长身份由 `ADMIN_USERNAME`（或逗号分隔的 `ADMIN_USERNAMES`）指定；两者都未配置时，默认**最早注册的账号**为站长。
- 接口：公开 `GET /api/projects`；仅站长可用 `GET /api/admin/projects`、`POST /api/admin/projects`、`PUT /api/admin/projects/:id`、`DELETE /api/admin/projects/:id`（需 `Authorization: Bearer <token>`）。
- 后台修改后刷新首页即可看到最新项目；`projects.json` 无需再手动改（它只在数据库为空时做初始化种子与离线回退）。

## 本地开发

```bash
cd render-backend
cp ../env/cclyyds666.env.example .env   # 或自行导出环境变量
npm ci
npm run dev
```

需要环境变量：

- `DATABASE_URL` — Neon / PostgreSQL
- `JWT_SECRET` — 登录 token 签名
- `ALLOWED_ORIGINS` — 如 `https://cclyyds666.github.io,http://localhost:3000`
- `AI_API_KEY` / `AI_API_BASE_URL` / `AI_MODEL` — Agnes AI（可选）
- `ADMIN_USERNAME` / `ADMIN_USERNAMES` — 站长用户名（可逗号分隔多个；管理项目后台与删除留言；未配置时默认最早注册账号为站长）

## 测试

```bash
cd render-backend && npm test
```

## 发帖带图说明

图片以 base64 嵌入 Markdown。前端会在浏览器内压缩（最长边 1280、JPEG ~0.72），
后端 `express.json` 限制 **6mb**，帖子内容上限 **2_000_000** 字符。
发布前若仍提示过长，请减少张数。
