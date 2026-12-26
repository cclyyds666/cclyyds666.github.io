# 个人网页工程说明

更新时间：2026-07-15

## 当前项目状态

- 技术栈：Node.js 24、ESM、Express 5、PostgreSQL（`pg` / Neon）、Vitest + Supertest。
- **唯一后端**：`render-backend/`。根目录 `src/` 已废弃，仅作兼容提示。
- 前端静态资源：`render-backend/public/*.html`（Pages 与 Render 同源目录）。
- 已有功能：注册/登录、资料、帖子（Markdown + 压缩 base64 图）、留言、访问统计、Agnes AI 助手、今日签。

## 部署

- Render：`render.yaml` → `cd render-backend && npm ci` / `npm start`，health：`/api/health`。
- GitHub Pages：`.github/workflows/pages.yml` 上传 `render-backend/public`。
- CORS：`ALLOWED_ORIGINS=https://cclyyds666.github.io`。

## AI（Agnes）

- 后端固定代理：`AI_API_KEY` + `AI_API_BASE_URL` + `AI_MODEL`（默认 `agnes-1.5-flash`）。
- 前端只提交 `{ prompt }`，不收集用户 Key。
- `/api/ai/chat` 需登录；有 prompt 长度上限与简易按用户限流。
- `/api/ai/config` 仅返回 `enabled` / `model`，不暴露 baseUrl。
- `/api/ai/daily-quote` 公开，按自然日内存缓存。

## 发帖带图（2026-07-15 修复）

根因：手机原图转 base64 后远超旧限制（content 50 万字 + `express.json` 1mb），后端返回「标题或内容过长」。

已调整：

1. `express.json` → **6mb**
2. POST/PATCH 帖子 content 上限统一 → **2_000_000**
3. 前端 canvas 压缩：最长边 1280，JPEG 质量约 0.72，单张过大再降质
4. 更明确的过长错误文案

## 安全维护（2026-07-15）

- `.gitignore` 忽略 `env/`、`*.env`
- 帖子 Markdown 经 DOMPurify 再 `innerHTML`
- 删除留言仅 `ADMIN_USERNAME` 对应用户
- AI 上游错误不直出内部信息

## 建议环境变量

| Key | 说明 |
|---|---|
| `DATABASE_URL` | Neon 连接串 |
| `JWT_SECRET` | 必填生产环境 |
| `ALLOWED_ORIGINS` | 逗号分隔前端源 |
| `AI_API_KEY` / `AI_API_BASE_URL` / `AI_MODEL` | Agnes |
| `AI_PROMPT_MAX_CHARS` | 默认 4000 |
| `ADMIN_USERNAME` | 站长用户名（删留言） |

## 维护注意

1. 只改 `render-backend/`，不要在根 `src/` 加功能。
2. 大图仍走 base64 入库，库体积会涨；长期可改对象存储。
3. Render free 会冷启动，前端需容忍首请求慢。
4. **每次代码编辑前**，先把计划写入本文件（`docs/project-plan.md`），再动手改代码。此规则已写入 `CLAUDE.md`。

---

## 实施计划：访问计数 + 维护优化（2026-07-15）

### 问题

1. 页脚「本站累计访问」不刷新当前访问：先 `loadVisitCount()` 再 `sendBeacon`，beacon 不可 await，页面不二次拉总数。
2. `sendBeacon(url, JSON.stringify(...))` 发成 `text/plain`，Express 解析不到 body，path 恒为 `/`。
3. 用户栏 `innerHTML` 拼接 nickname/username/avatarUrl → XSS。
4. DOMPurify CDN 失败时 Markdown fail-open。
5. `requestJson` 给 GET 也带 `Content-Type: application/json`，多余 preflight。
6. `/api/ai/daily-quote` 无速率限制，可刷 AI 额度。

### 方案

1. 新增共享脚本 `render-backend/public/site-visit.js`：await POST `/api/visit`（JSON）→ 再 GET count 更新 `#visitCount`。
2. 九个页面去掉内联 visit 逻辑，改为 `<script src="site-visit.js">`。
3. 后端：`text/plain` 兼容解析 visit body；visit/count 失败返回非 2xx；daily-quote 简易 IP 限流；`trust proxy` 便于真实 IP。
4. `index.html` / `homee.html`：用户栏 DOM 安全构建；`renderMarkdown` 无 DOMPurify 时 textContent 回退；`requestJson` 仅有 body 时设 Content-Type。
5. 测试：visit 写入/计数、text/plain 兼容、daily-quote 不无限调用（如可 mock）。

### 涉及文件

- `CLAUDE.md`
- `docs/project-plan.md`、`render-backend/docs/project-plan.md`
- `render-backend/public/site-visit.js`（新建）
- `render-backend/public/*.html`（九页）
- `render-backend/src/app.js`
- `render-backend/tests/api.test.js`

### 验证

- `cd render-backend && npm test`
- 浏览器打开页面：访问数应在记录后递增；刷新再增 1
- 合并推送 main 触发 Pages + Render

### 状态

- [x] 已实现并测试

### 结果摘要

- 共享 `site-visit.js`：先 POST 再 GET，页脚显示当前累计
- 后端兼容 text/plain visit body；失败返回 503
- 用户栏 DOM 安全构建；DOMPurify 缺失 fail-closed
- 用户名禁 `<>"'` 等；头像仅 http(s)
- daily-quote 按 IP 限流；trust proxy 开启
- 测试 17 项（含 visit / text-plain / unsafe username）

---

## 实施计划：保活 + 列表瘦身 + 限流 + 前端合并 + SRI（2026-07-15）

### 问题 / 目标

1. Render Free 会休眠，首请求慢 → GitHub Actions 定时 ping `/api/health`。
2. 帖子列表返回完整 base64 正文 → 首页过慢。
3. 注册/登录/留言/发帖无限流 → 易被刷。
4. `index.html` 与 `homee.html` 双份 SPA 逻辑漂移。
5. marked/DOMPurify CDN 无 SRI。

### 方案

1. 新增 `.github/workflows/keep-render-awake.yml`：每 12 分钟 curl health，允许 `workflow_dispatch`。
2. `GET /api/posts` 列表项去掉 `data:image/...` 大图或截断正文；`GET /api/posts/:id` 仍返回全文。前端列表若需全文可点开详情，或继续用列表但渲染摘要。
3. 复用现有 `enforceAiRateLimit` 思路，通用 IP 限流：register/login/messages/posts。
4. 抽 `render-backend/public/site-app.js` 承载共用 API/用户栏/发帖逻辑；`index.html` 与 `homee.html` 只保留页面结构差异（AI 区块仅 homee）。
5. CDN script 加 `integrity` + `crossorigin="anonymous"`（用已知版本哈希）；`target=_blank` 加 `rel="noopener noreferrer"`。
6. **前端冷启动提示**：共享脚本轮询 `/api/health`；未就绪时页脚/状态区显示「后端唤醒中…」，就绪后自动恢复并刷新帖子/访问数。

### 涉及文件

- `docs/project-plan.md`、`render-backend/docs/project-plan.md`
- `.github/workflows/keep-render-awake.yml`
- `render-backend/src/app.js`
- `render-backend/tests/api.test.js`
- `render-backend/public/site-app.js`（新建）
- `render-backend/public/site-visit.js`（冷启动提示）
- `render-backend/public/index.html`、`homee.html`
- 可能小改 `board.html` 等

### 验证

- `cd render-backend && npm test`
- 列表接口响应明显小于带图全文
- 限流触发返回 429
- 合并推送 main 后 Actions 出现 keep-awake workflow
- 冷启动时页脚显示唤醒提示，恢复后数字刷新

### 状态

- [x] 已实现并测试

### 结果摘要

- GitHub Actions `keep-render-awake.yml` 每 12 分钟 ping `/api/health`
- 帖子列表剥离 base64 图并截断正文；详情仍返回全文
- 注册/登录/留言/发帖 IP 限流（60s/30 次）
- 共用 `site-app.js`；index/homee 仅结构差异（AI 仅 homee）
- marked@15.0.12 + DOMPurify@3.2.6 加 SRI；Gravatar 加 rel=noopener
- 前端冷启动：轮询 health，页脚 `#backendStatus` 提示唤醒中
- 测试 18 项通过

---

## 实施计划：主页真正统一 + 列表可展开看图（2026-07-15）

### 澄清

上一轮“合并 index/homee”指的是 **共用 `site-app.js` 逻辑**，不是删掉其中一个页面。  
所以两个 HTML 内容仍不同（homee 有 AI，index 没有），容易误解。

### 问题

1. 用户期望“一个主页”，不是两套入口。
2. 列表为提速去掉 base64 图后，前端没有“展开全文”，看起来像照片丢了；照片仍在数据库/`GET /api/posts/:id`，但网页看不了。

### 方案

1. **主页统一到 `index.html`**：把 AI 区块放进 index；`homee.html` 改为跳转 `index.html`；全站导航“主页”指向 `index.html`。
2. **列表展开全文**：摘要帖显示「展开全文 / 查看图片」；点击后请求 `GET /api/posts/:id`，用完整 Markdown（含图）替换该条。
3. 摘要仍剥离大图以保速度；详情/展开才加载图片。

### 涉及文件

- `docs/project-plan.md`
- `render-backend/public/site-app.js`
- `render-backend/public/index.html`
- `render-backend/public/homee.html`
- 各页导航中的 `homee.html` 链接（可选批量改）
- `render-backend/tests/api.test.js`（如需）

### 验证

- 打开 `/` 有 AI + 帖子列表
- `homee.html` 跳到 index
- 带图帖列表显示摘要；点展开后图片可见
- `npm test`

### 状态

- [x] 已实现并测试

### 结果摘要

- `index.html` 成为唯一主页（含 AI + 帖子）
- `homee.html` 改为跳转 index，避免双主页
- 全站导航“主页”指向 index
- 列表摘要仍不带大图；点击「展开全文 / 查看图片」请求 `/api/posts/:id` 显示完整图文
- 测试 18 项通过

---

## 实施计划：项目博客型首页 + 隐藏入口保留原主页（2026-12-23）

### 问题

希望 `cclyyds666.github.io` 根路径从「完整个人主页」改为「项目 + 博客」展示型首页，同时原来的完整主页（AI 助手、登录注册、发帖）仍可访问。

### 方案

1. 新的 `index.html` 改为项目博客首页：便当盒 Hero（今日签、项目/文章/访问统计）+ `projects.json` 驱动的项目卡片网格 + 最新文章双栏 + 侧栏简介；项目数据独立放 `projects.json`，方便增删改查。
2. 原统一主页（`site-app.js` + AI + 帖子 + 登录/发帖弹窗 + 音乐播放器）原样迁到 `homee.html`，作为「完整主页」。
3. 页脚版权文字中的 `Ccl` 是隐藏入口，样式与普通文字一致，点击进入 `homee.html`。
4. 新首页沿用全站 `st.css` 配色与暗色模式，自带后端唤醒轮询（`#backendStatus`）与访问统计（`#statVisits` / `#visitCount`），复用 `/api/health`、`/api/visit`、`/api/visits/count`、`/api/ai/daily-quote`、`/api/posts`。

### 涉及文件

- `render-backend/public/index.html`
- `render-backend/public/homee.html`
- `render-backend/public/projects.json`（新增）
- `render-backend/tests/api.test.js`（入口页断言更新）
- `README.md`
- `docs/project-plan.md`、`render-backend/docs/project-plan.md`

### 验证

- `cd render-backend && npm test`
- 桌面 / 移动端本地渲染检查（亮色与暗色）
- 页脚 `Ccl` 可进入 `homee.html`；`homee.html` 保留 AI 与帖子功能

### 状态

- [x] 已实现并测试

### 结果摘要

- `index.html` 为项目博客首页，项目数据来自 `projects.json`
- `homee.html` 为原完整主页，页脚 `Ccl` 为隐藏入口
- 新首页复用后端唤醒与访问统计逻辑
- 测试 19 项通过

---

## 实施计划：项目大观与博客全文阅读（2026-12-23）

### 问题

首页项目卡片和文章卡片原本不可点击：只能看到摘要，无法阅读项目详细介绍或博客全文。

### 方案

1. **统一阅读弹窗**：在首页加入 `#readerModal`（复用 `st.css` 的 `.modal-overlay` / `.modal-content`），支持点击遮罩、关闭按钮、Esc 关闭。
2. **项目大观**：`projects.json` 每个项目新增可选 `detail`（Markdown 正文）；填了之后卡片封面、标题、「项目详情 →」都会打开弹窗展示完整介绍与访问项目 / 源码链接；未填 `detail` 的项目保持原外链行为。
3. **博客全文**：文章卡片整卡可点击（支持键盘 Enter / 空格），点击后按 `id` 请求 `GET /api/posts/:id` 获取完整 Markdown（含 base64 配图）渲染；失败时回退显示列表摘要并提示。
4. **安全渲染**：引入与完整主页一致的 `marked@15.0.12`（SRI）与 `DOMPurify@3.2.6`（SRI），允许 `data:image` 用于帖子配图；CDN 不可用时降级为纯文本展示，不直接注入 HTML。

### 涉及文件

- `render-backend/public/index.html`
- `render-backend/public/projects.json`
- `render-backend/tests/api.test.js`（入口页断言补充 `readerModal`）
- `README.md`
- `docs/project-plan.md`、`render-backend/docs/project-plan.md`

### 验证

- `cd render-backend && npm test`
- 本地 mock 环境下点击文章卡 / 项目卡可弹出并渲染正文、可关闭
- 移动端与暗色模式下弹窗布局正常

### 状态

- [x] 已实现并测试

### 结果摘要

- 首页支持弹窗阅读项目详情与博客全文
- `projects.json` 新增 `detail` 字段并填充 3 个项目
- 新样式兼容暗色模式与移动端
- 测试 19 项通过

---

## 实施计划：项目管理后台 /manage + 项目数据入库（2026-12-23）

### 问题

修改首页项目信息不能总靠改 `projects.json` / 代码；希望在站内维护，但后台入口不能出现在任何公开页面上，且必须登录站长账号才能操作。

### 方案

1. **项目数据入库**：新增 `projects` 表（`id/title/glyph/accent/featured/status/year/summary/tags/link/repo/image/detail/sort_order`）；服务启动迁移后，若表为空则用 `public/projects.json` 一次性导入种子数据。
2. **公开接口**：`GET /api/projects` 返回项目列表；首页优先请求该接口（2.5s 超时），失败时回退静态 `projects.json`，后端唤醒成功后再自动刷新一次。
3. **站长鉴权**：`ADMIN_USERNAME` / `ADMIN_USERNAMES`（逗号分隔）；均未配置时默认最早注册账号为站长。新增管理接口 `GET/POST /api/admin/projects`、`PUT/DELETE /api/admin/projects/:id`，未登录 401、非站长 403；同时把删除留言的站长判断统一为同一函数。
4. **隐藏后台页面**：`render-backend/public/manage/index.html`，全站无入口链接、`noindex`、`robots.txt` 禁止收录；登录后进入项目管理台，支持项目列表、新建、编辑、删除与实时预览；普通用户显示 403 提示。
5. **校验**：项目标识 slug、标题长度、链接仅 http(s)、封面图仅 http(s) 或站内相对路径、标签数量与长度、详情 Markdown 长度上限；项目保存/删除接口纳入限流。

### 涉及文件

- `render-backend/src/db/database.js`（projects 表）
- `render-backend/src/db/projects.js`（新增：校验、响应映射、种子导入）
- `render-backend/src/app.js`（项目接口、管理鉴权、CORS 增加 PUT）
- `render-backend/src/server.js`（启动时导入种子）
- `render-backend/public/manage/index.html`（新增后台页）
- `render-backend/public/robots.txt`（新增）
- `render-backend/public/index.html`（改为优先读 `/api/projects`，回退 `projects.json`）
- `render-backend/tests/api.test.js`
- `README.md`、`docs/project-plan.md`、`render-backend/docs/project-plan.md`

### 验证

- `cd render-backend && npm test`（项目 CRUD、权限、入口隐藏）
- headless 本地 mock 检查登录页、管理台（亮色 / 暗色 / 移动端）与首页 API 数据渲染
- 推送 main 后 Render 自动迁移建表并导入种子，Pages 部署新后台页

### 状态

- [x] 已实现并测试

### 结果摘要

- 项目数据存 PostgreSQL `projects` 表，首页经 `GET /api/projects` 读取，静态 `projects.json` 保留为种子与离线回退
- `/manage/` 后台无全站入口、noindex + robots 禁止收录，需站长登录（普通用户 403）
- 支持新建 / 编辑 / 删除项目，字段校验与限流齐全
- 测试 21 项通过；本地 mock 截图验证通过

---

## 实施计划：项目图集（照片上传 / 拼贴展示 / 沉浸灯箱）（2026-12-23）

### 问题

项目详情展开时只有文字，看不到项目截图或照片；需要能在 `/manage` 后台上传照片，并解决「照片较多时怎么展示」的问题（列表过长、加载慢、浏览跳转不便）。

### 方案

1. **照片存 PostgreSQL**：新增 `project_photos` 表（`project_id` 外键级联删除、`caption/alt/width/height/sort_order`、主图 `data` BYTEA + 缩略图 `thumb_data` BYTEA），避免 Render 临时磁盘丢失；上传前浏览器端压缩（主图长边 1600、质量 0.82 左右；缩略图长边 480），服务端只接受 jpeg/png/webp 并校验文件头与大小。
   - 接口：公开 `GET /api/projects` 的每个项目带 `photos` 元数据（`id/caption/alt/width/height/sortOrder/url/thumbUrl`）；公开取图 `GET /api/projects/:id/photos/:photoId?size=thumb`，带 `Cache-Control: immutable`。
   - 站长接口：`POST /api/admin/projects/:id/photos`（单张上传）、`PATCH .../photos/:photoId`（说明文字）、`DELETE .../photos/:photoId`、`PUT .../photos/order`（重排）、`POST /api/admin/projects/:id/cover`（把某张照片设为项目封面 / 取消封面）。
   - 限制：每项目最多 36 张；主图解码后 ≤ 1.5MB、缩略图 ≤ 300KB；写接口限流；删除照片若正被用作封面则自动清空封面。
2. **后台照片管理**：编辑区新增「项目图集」模块（新建项目保存后可用）。支持多选、拖拽文件、Ctrl+V 粘贴截图；顺序上传并显示进度；照片卡片支持拖动或 ↑↓ 调整顺序、编辑说明、设为封面、删除。
3. **首页展示（照片很多时的处理）**：
   - 详情弹窗内先展示「拼贴预览」：1 张单图、2 张并排、3 张一大两小、4 张 2×2、5 张及以上一大四小并在末格显示 `+N`；只加载缩略图，移动端自动收敛为最多 3 格（末格 `+N`）。下方显示「共 N 张 · 查看全部照片」。
   - 点击任意照片进入**沉浸式灯箱**：大图 `contain`（用缩略图做模糊背景占位，大图加载完成后淡入）、说明文字、左右切换 + 键盘 ←/→ + 移动端左右滑动、底部横向缩略图胶片条（当前项自动滚动居中）、顶部计数与「网格」视图切换（照片多时可一屏总览跳转）、`Esc` 关闭；相邻大图预加载。
   - 首页封面也支持用后台选的照片（`image` 为 `/api/...` 时前端自动拼 API 基址）。
4. **兼容与降级**：后端未唤醒时首页仍回退 `projects.json`（无照片则只显示文字，不影响现有功能）。

### 涉及文件

- `render-backend/src/db/database.js`（`project_photos` 表与索引）
- `render-backend/src/db/projects.js`（照片校验、data URL 解析、响应映射、封面路径校验）
- `render-backend/src/app.js`（取图、上传、编辑、删除、排序、封面接口；列表带 photos 元数据）
- `render-backend/public/manage/index.html`（图集管理 UI、压缩、上传、排序、封面）
- `render-backend/public/index.html`（详情拼贴 + 灯箱 + 封面解析）
- `render-backend/tests/api.test.js`（照片接口与权限测试）
- `README.md`、`docs/project-plan.md`、`render-backend/docs/project-plan.md`

### 验证

- `cd render-backend && npm test`
- headless 本地 mock 截图检查：后台图集管理、首页详情拼贴（少量/多张）、灯箱大图与网格视图、移动端
- 推送 main 后 Render 自动迁移建表，Pages 部署新页面

### 状态

- [x] 已实现并测试

### 结果摘要

- 新增 `project_photos` 表与图集接口（公开取图 + 站长上传 / 说明 / 删除 / 排序 / 封面）；首页列表返回每个项目的照片元数据
- 后台 `/manage` 新增图集管理：浏览器压缩与缩略图、多选 / 拖拽 / 粘贴上传、排序、说明、设为封面、删除；每项目上限 36 张
- 首页项目详情：拼贴预览（1 / 2 / 3 / 4 / 5+ 张及移动端收敛 3 格 +N）；沉浸灯箱（模糊占位、切换、键盘 / 滑动、胶片条、网格总览）
- 测试 22 项通过；本地 mock 截图验证灯箱、网格、移动端与管理台（亮 / 暗 / 移动端）

---

## 首页嵌入式作品集（2026-12-26）

### 问题

简历需要一个能直达项目经历的网址。现有首页只展示本站相关项目，数据库已有数据，修改首次启动种子不能更新线上列表。

### 方案与文件

- 在 `render-backend/public/projects.json` 中单列三项嵌入式作品，写清分工、技术选择和实测结果。原有项目继续由后台维护，不改写数据库。
- 在 `render-backend/public/index.html` 增加可直接访问的作品区和项目详情，沿用原有图集和阅读弹窗。本地作品优先展示，后台同 ID 项目补充图集和内容，不重复计数。
- 在 `render-backend/public/image/` 添加三张带文字说明的技术示意图，在 `README.md` 记录入口和维护方式。

### 验证

运行现有测试，检查亮暗主题、桌面和手机排版、详情与历史导航、原有项目及图集、后台超时和同 ID 合并。发布后检查 Pages 上的作品区、图片和深链接。

## 作品集统一由项目后台管理（2026-12-26）

### 问题

首页固定展示三条本地记录，导致站长无法通过现有后台完整修改或删除作品，项目卡片也没有明确技术栈和本人职责。

### 方案与文件

- 在 `render-backend/src/db` 增加项目分区、角色、封面说明与一次性导入记录；通过事务导入 `public/projects.json` 的三项作品，已有同名 ID 和图集均不覆盖。删除后重启也不重复导入。
- 在 `render-backend/src/app.js` 和 `public/manage/index.html` 扩展现有项目接口和表单，沿用原来的权限、排序、标签和图片管理。
- 首页 `public/index.html` 按后台返回的分区展示，明确列出技术栈、职责与结果；成功返回空列表时也遵从后台。保留简历深链接和图集。更新维护说明与回归测试。

### 验证与发布

检查首次导入、保留原有数据、回滚、删除及重启；本地测试增删改查与跨区移动，检查手机和桌面布局、图集、深链接及离线状态。先确认线上接口导入成功，再切换首页并复查公开内容。
