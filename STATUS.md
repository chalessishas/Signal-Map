# Signal-Map — 进度交接书

## 最新审计与收尾记录（2026-12-27 08:20 EST）

### 修复与新增清单
- **安全与鉴权加固（`src/lib/auth.ts`）**：
  - 统一常量时间校验（`crypto.timingSafeEqual`），重构 `/api/cron/ingest`、`/api/cron/newscast`、`/api/admin/stats`、`/api/admin/re-ingest/[sourceId]` 为默认拒绝（fail-closed）；修复 `/api/cron/ingest` 漏认 Vercel Cron `Authorization: Bearer <CRON_SECRET>` 与未设 `ADMIN_TOKEN` 时放行的问题。
  - 修复 `/auth/callback` 的 Open Redirect 漏洞（校验 `next` 仅允许同源相对路径）。
  - 修复 `MapPanel` Leaflet tooltip 拼接原始名称的 XSS 风险（HTML 转义），以及 `NewscastPlayer` / RSS 解析中对非 `http(s):` 链接的过滤。
  - 为 `/api/chat` 增加内存滑动窗口 IP 限流（15 req/min）、畸形 JSON 400 处理、20s 请求超时与正在进行活动上下文补充。
- **时区、热力与采集管线修复**：
  - 新增 `src/lib/time.ts`：全链路锚定 `America/New_York`（含 EST/EDT DST 边界），修复 Vercel UTC 服务器下 `events.ts`（`Later Today`）、`newscast.ts`（`fetchTodayEvents` 与 `NewscastEpisode.date` 午夜键不一致）、`building/[id]` 时间展示、`SubmitEventForm` `datetime-local` 偏移 4–5 小时的问题。
  - 修复 `endTime === null` 的过期事件在 `events.ts` 与前端永远判定为"正在进行（T4 红色）"的缺陷，统一收敛为 2 小时默认持续窗口。
  - 修复 `normalizer.ts` `DIRECT_MAPPINGS` 硬编码生产旧 ID（`bld_xxx`）在新 seed（CUID）数据库触发 FK 报错的问题：改为按规范建筑名解析并兼容旧 ID 兜底，同时加固短词/停用词误匹配与标点后缀。
  - 修复 `ical-parser.ts` 将 `TZID` 参数全部大写导致非美东时区查表失败、`VALUE=DATE` 按本地时区解析的缺陷；为全部 5 个数据源 parser 及 DeepSeek / DashScope 外部请求补齐 `AbortSignal.timeout`。
  - 修复 `service.ts`：重现事件恢复 `status = "ACTIVE"`，并加进程内 single-flight 去重锁防止高并发 stale SSR 引发采集风暴。
- **电台、早报、管理后台与前端修复**：
  - 修复 `/admin` 单源 `Re-ingest` 按钮误发 `GET ?token=` 到 `POST`-only 接口（`x-admin-token`）导致必然 405/401 的缺陷，修复 `window.location.search` 水合警告并补充操作结果提示。
  - 修复 `RadioPlayer` 播放启动时 `useEffect([period, isPlaying])` 覆写 `onended` 导致首曲后跳过 DJ 播报并重复拉取播放列表的缺陷，并传入 `initialPeriod` 避免水合漂移。
  - 修复 `/radio-dashboard` 每次访问串行触发 4 次未缓存 DeepSeek API 调用的问题（改为单次查库 + 10 分钟 `unstable_cache` + 并行）。
  - 修复 `radio.ts` / `newscast.ts` DashScope SSE WAV 头部尺寸与采样率读取（从首片 WAV 头读取实际采样率而非硬编码 16kHz，超长句切分防越 500 字符上限，自动写入 `durationSec`，解码 RSS HTML 实体）。
  - 修复 `MapPanel` 在 React Strict Mode 异步加载 `buildings.geojson` 期间 unmount 泄漏 Leaflet 实例、底部卡片重复链接；修复 `EventSidebar` 隐藏 0 计数噪声分类及无 Supabase 环境变量时崩溃；修复 `CommentSection` 重复建客户端、提交异常卡死 `posting`；修复 `building/[id]` 缺失 CSS 变量（`--ink*` → `--text-*`）及 `globals.css` 移动端媒体查询被后续组件样式覆盖、控件重叠问题。
  - 修复 `/api/newscast` 无效日期/非法 `limit` 抛 500、`/api/comments` 无效外键抛 500、`/api/events` 时间窗倒置校验。
- **自动化测试与工程卫生**：
  - 新增 6 组零外部依赖单元测试（`npm test`）：覆盖 `time`、`auth`、`events`、`normalizer`、4 个 ingest parsers、`radio` & `newscast`。
  - 移除被 git 误跟踪的 `tsconfig.tsbuildinfo` 并补全 `.gitignore`；修正 `.env.example`（端口 `5432` Session Pooler 及完整变量清单）、`scripts/setup.sh`、`README.md` 与 `CLAUDE.md`。

### 实测验证结果（退出码全为 0）
| 验证项 | 命令 | 结果 |
|--------|------|------|
| 静态资源核查 | `manifest.json` + `buildings.geojson` 校验脚本 | 20/20 电台 MP3 齐全；GeoJSON 1,236 栋合法 |
| TypeScript 严格检查 | `npm run typecheck` (`tsc --noEmit`) | 0 errors（exit 0） |
| 离线单元测试 | `npm test` (`tsx --test "src/**/*.test.ts"`) | **35/35 pass**（8 suites，0 fail，1.5s） |
| Next.js 生产构建 | `npm run build` (`next build`) | 13/13 静态页 + 20 路由编译与类型检查全绿（exit 0） |
| 生产服务 HTTP 冒烟 | `next start` 本地动态端口 22 项端点校验 | **22/22 PASS**（含 401 fail-closed、405 校验、畸形 JSON/日期 400、Open Redirect 阻断、`/admin` 200、`/api/radio/playlist` 200） |

### 剩余外部 / 人工项
- **线上部署与密钥同步**：本次严格在本地隔离仓验证（未执行 `git push` 或线上部署）；需由本人审核并 `git push` 触发 Vercel 部署，同时核对 Vercel 环境变量中 `ADMIN_TOKEN` 与 `CRON_SECRET` 均已配置（cron 现已 fail-closed）。
- **实时数据库与外部 API 端到端联调**：本次未连接线上 Supabase 数据库，也未调用收费的 DeepSeek / DashScope API；上线后建议用真实 `ADMIN_TOKEN` 测一次 `/admin` 单源 `Re-ingest` 及 `/api/cron/newscast`。
- **ESLint 套件**：`package.json` 保留了 `"lint": "next lint"`，但 `devDependencies` 未安装 `eslint` / `eslint-config-next`（如需独立 lint 门禁，可后续显式引入）。

---

## 项目概述
UNC Chapel Hill 校园实时活动地图，聚合 5 个校内数据源，在交互式地图上展示 171 栋种子建筑（1,236 栋 OSM GeoJSON 多边形）的事件热力等级，集成校园 AI 电台、Tar Heel Morning Brief 每日早报与 Signal AI 助手。

## 当前状态
已部署上线，运行在 `hdmap.live`（Vercel）。校园 AI 电台、每日早报与 AI 助手均已上线；本地仓已完成全面安全、时区、采集、电台、管理后台、移动端样式修复与 35 项单元测试补齐，待本人审阅后推送部署。

## 技术栈
Next.js 15 + React 19 + TypeScript + Leaflet (CARTO Voyager) + Prisma 6 + PostgreSQL (Supabase) + Zod

## 部署信息
- 线上地址：hdmap.live
- 托管平台：Vercel
- 数据库：Supabase PostgreSQL（项目 ref: `cxdgxavccjuztrwsyhdq`，us-east-1）
- 仓库：https://github.com/chalessishas/Signal-Map
- 主分支：`main`

## 环境变量清单
| 变量名 | 用途 | 获取方式 |
|--------|------|----------|
| `DATABASE_URL` | Supabase 连接池（session mode, 端口 5432） | Supabase Dashboard → Connect |
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase Auth 前端地址（登录/评论/投稿） | Supabase Dashboard → API |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabase Auth 匿名公钥 | Supabase Dashboard → API |
| `ADMIN_TOKEN` | 保护 `/admin`、`/api/admin/*` 与手动 cron 端点 | 自定义强随机串 |
| `CRON_SECRET` | Vercel Cron `Authorization: Bearer` 校验 | Vercel Dashboard |
| `DEEPSEEK_API_KEY` | AI 播报文案 / 早报脚本 / Signal 助手 | DeepSeek 控制台 |
| `DASHSCOPE_API_KEY` | 语音合成（`qwen3-tts-flash`） | 阿里云 DashScope 控制台 |
| `SIGNAL_MAP_LOG_UNMATCHED` | 可选，设为 `"1"` 记录未匹配建筑文本 | 自定义 |

注意：Prisma 需要 session mode pooler（端口 5432），transaction mode（6543）会卡住。

## 架构 / 数据流
```
用户打开地图 → page.tsx (Server Component)
  ├→ 检查数据新鲜度（>1h 则后台 single-flight 触发 ingest，55s 超时）
  ├→ prisma.building.findMany() 获取 171 栋建筑
  ├→ computeBuildingHeatLevels() 按美东时间计算热力等级 (T0-T4)
  └→ 渲染 <EventSidebar> + <MapPanel> (Leaflet + Radio + Morning Brief + Signal Chat)

用户点击建筑 → /api/events?buildingId={id}
  └→ 返回 happening now + upcoming 事件列表

后台 ingest（GitHub Actions 每小时 :17 + Vercel Cron 每日兜底）→ /api/cron/ingest
  ├→ 5 个解析器: Heel Life / UNC Calendar / Libraries / Athletics / CPA（均带 15s 超时）
  ├→ normalizeEvents() 匹配建筑（规范名/旧ID直映 + 缩写 + token 重叠 + 多地点拆分 + Haversine <100m）
  └→ 写入/更新 Event 表（重现恢复 ACTIVE），标记消失的未来事件为 CANCELLED
```

## 已完成
- [100%] 交互式地图 + 1,236 栋建筑 GeoJSON 多边形 + 171 栋 UNC 种子建筑
- [100%] 美东时区热力等级系统 (T0-T4) + 呼吸发光动画 + 无 `endTime` 2h 兜底
- [100%] CLE 学分事件追踪（蓝色虚线边框 + 徽章）
- [100%] 建筑搜索（模糊匹配名称 + 别名）+ 侧边栏活跃分类去噪
- [100%] 5 个数据源解析器 + 自动刷新（GitHub Actions 每小时 + Vercel Cron + SSR 兜底）
- [100%] 事件去重 + 过期/取消状态流转 + 单飞并发保护
- [100%] Admin Dashboard（系统概览 + 单源/全量重采集）
- [100%] 校园 AI 电台（DeepSeek 文案 + DashScope TTS + 20 首 CC0 音乐 + 4 时段切换 + `/radio-dashboard`）
- [100%] Tar Heel Morning Brief 每日早报（RSS + NWS 天气 + 今日活动 + 分段 WAV 合成）
- [100%] Signal AI 活动助手（48h 实时+即将活动上下文 + 限流保护）
- [100%] 移动端悬浮控件避让与样式级联修复
- [100%] 离线自动化测试套件（35/35 通过）与构建/冒烟验证

## 进行中 / 待完成（产品规划项）
- [0%] 课程表集成（找同学功能）
- [0%] 任务市场（南北校区跑腿）
- [0%] CLE 事件推送通知

## 关键决策记录
| 日期 | 决策 | 原因 |
|------|------|------|
| - | 用 CARTO Voyager 瓦片替代 Google Maps | 免费，不需要 API key |
| - | Supabase PostgreSQL 而非 SQLite | 支持多用户并发 + 云端持久化 |
| - | Server Components 渲染首屏地图 | SEO + 减少客户端 JS 体积 |
| 2026-03-21 | 移除 schema.prisma 中的 directUrl | Direct 端口 DNS 解析失败，用 session pooler 替代 |
| 2026-03-24 | TTS 从 ElevenLabs 切换为阿里 DashScope qwen3-tts-flash | ElevenLabs 免费额度少 + 贵；DashScope 几乎免费 |
| 2026-03-24 | DashScope 用国内端点 + SSE 模式获取 base64 | 国际端点 key 无效；非 SSE 返回的 OSS URL 在美国 403 |
| 2026-03-25 | Vercel Cron 从每小时降为每日，补 GitHub Actions 每小时采集 | Hobby plan 限制，GitHub Actions + SSR 新鲜度检查兜底 |
| 2026-03-25 | 电台上线，环境变量通过 vercel env add 设置 | 完成 DeepSeek + DashScope 全链路 |
| 2026-12-27 | 全仓安全/时区/采集/电台/后台审计收尾并引入 `node:test` 单测 | 消除零测试、UTC 时区漂移、假 T4、cron 鉴权/Open Redirect/XSS 等高风险缺陷 |

## 已知问题
- `prisma/migrations/` 为早期 SQLite 遗留目录，当前 PostgreSQL 使用 `npx prisma db push`
- `package.json#prisma` 配置方式将在 Prisma 7 废弃，未来升级时迁移到 `prisma.config.ts`
- `/api/chat` 限流为进程内内存滑动窗口（Serverless 多实例各自计数）

## 快速上手
```bash
git clone https://github.com/chalessishas/Signal-Map.git
cd Signal-Map
cp .env.example .env   # 填入 Supabase Session Pooler (port 5432) 连接字符串
npm install
npx prisma db push     # 同步 schema 到数据库
npx prisma db seed     # 写入 171 栋 UNC 建筑与 5 个数据源
npm run ingest         # 采集 5 个校内数据源真实活动
npm test               # 运行 35 项离线单元测试
npm run dev            # 默认 localhost:3000
```
