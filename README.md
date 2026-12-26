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

- 首页 `/#projects` 直达嵌入式作品集。各项目可单独分享：`/#project/tank-robot`、`/#project/esp32-s3`、`/#project/maixcam-aiming`。
- `render-backend/public/projects.json` 中的 `portfolio` 数组管理置顶作品与顺序，`image` 和 `diagramAlt` 分别是技术示意图和文字说明。作品不依赖后台启动，不写入数据库。后台新建同 ID 项目后，图集、非空详情和外链会在对应作品中展示，不会重复计数；删除后台条目后恢复静态介绍。
- 「其他项目」优先使用 `GET /api/projects`，后台未唤醒时先显示 `projects.json` 的 `items`，接口就绪后恢复后台内容。
- `render-backend/public/projects.json` 同时作为首次启动的数据种子：`projects` 表为空时自动导入，字段：`id/title/glyph/accent/featured/status/year/summary/tags/link/repo/image/detail/sortOrder`；`detail` 为可选 Markdown 正文，填了之后点击项目卡片会弹出项目大观，未填则卡片直接跳外链。
- 项目详情弹窗支持**图集拼贴**：1 张单图 / 2 张并排 / 3 张一大两小 / 4 张 2×2 / 5 张及以上一大四小并显示 `+N`（移动端收敛为最多 3 格）；只加载缩略图。点击任意照片进入**沉浸灯箱**：大图带模糊缩略图占位、说明文字、左右切换（键盘 ←/→、触屏滑动）、底部胶片条、网格总览与计数，`Esc` 关闭。
- 原完整主页（AI 助手、登录注册、发帖）保留在 `render-backend/public/homee.html`；首页页脚版权文字里的 `Ccl` 是隐藏入口，点击即可进入。
- 隐藏入口只是不显眼，GitHub Pages 为公开静态站，`homee.html` 仍可被直接访问。

## 项目管理后台

- 地址：`https://cclyyds666.github.io/manage`（本地 `http://localhost:3000/manage/`），全站所有页面都没有指向它的入口，并已用 `noindex` 与 `robots.txt` 禁止收录。
- 进入后需要**登录站长账号**才能增删改项目；普通注册用户打开只会看到 403 提示。
- 站长身份由 `ADMIN_USERNAME`（或逗号分隔的 `ADMIN_USERNAMES`）指定；两者都未配置时，默认**最早注册的账号**为站长。
- 项目接口：公开 `GET /api/projects`；仅站长可用 `GET /api/admin/projects`、`POST /api/admin/projects`、`PUT /api/admin/projects/:id`、`DELETE /api/admin/projects/:id`（需 `Authorization: Bearer <token>`）。
- 项目照片（图集）：存在 `project_photos` 表（随项目级联删除），每项目最多 36 张；主图解码后 ≤ 1.5MB、缩略图 ≤ 300KB，仅接受 JPG/PNG/WebP 并校验文件头。公开取图 `GET /api/projects/:id/photos/:photoId`（`?size=thumb` 取缩略图，`Cache-Control: immutable`）；站长接口 `POST /api/admin/projects/:id/photos`（单张上传）、`PATCH .../photos/:photoId`（说明文字）、`DELETE .../photos/:photoId`、`PUT .../photos/order`（重排）、`POST /api/admin/projects/:id/cover`（设为/取消项目封面；删除正用作封面的照片会自动清空封面）。
- 后台「项目图集」模块：新建项目保存后可用；支持多选、拖拽文件、`Ctrl+V` 粘贴截图，浏览器端自动压缩（主图长边 1600 / 缩略图长边 480）并生成缩略图；卡片可拖拽或 ↑↓ 排序、编辑说明、设为封面、删除。
- 后台修改后刷新首页即可看到最新图文。要更改嵌入式作品的卡片摘要、技术示意图和顺序，修改 `portfolio` 后重新发布 Pages。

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
