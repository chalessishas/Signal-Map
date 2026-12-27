# Signal-Map (hdmap.live)

UNC Chapel Hill 校园实时活动地图。聚合 5 个事件数据源，覆盖 171 栋种子建筑（1,236 GeoJSON polygons），展示 T0–T4 热力等级，支持用户事件提交、嵌套评论、CLE 学分追踪、校园 AI 电台、每日校园早报（Tar Heel Morning Brief）与 Signal AI 助手。

## Tech Stack

- **Framework:** Next.js 15 + React 19 + TypeScript
- **ORM:** Prisma 6.4.1
- **DB:** Supabase (PostgreSQL), session pooler on port 5432
- **Map:** Leaflet 1.9.4 (CARTO Voyager tiles)
- **Auth:** Supabase SSR (`@supabase/ssr`, optional in offline local dev)
- **Validation:** Zod 3.24.2
- **Testing:** Node built-in `node:test` via `tsx --test`
- **Fonts:** Crimson Pro (headings), Inter (body)
- **Deploy:** Vercel → hdmap.live

## Architecture

```
src/app/layout.tsx (Root Layout)
  ├─ /                    SSR 主页: 地图 + 侧边栏 + 电台 + 早报 + AI 助手
  │   ├─ AmbienceEngine   时段背景 (America/New_York)
  │   ├─ EventSidebar     左侧面板（统计、搜索、活跃分类、社区活动、投稿）
  │   └─ MapPanel         Leaflet 地图 + 建筑详情面板 + RadioPlayer + NewscastPlayer + ChatWidget
  ├─ /building/[id]       建筑详情页（正在进行 / 未来3天 / 历史活动 + 嵌套评论）
  ├─ /admin               管理后台（系统概览、匹配率、单源/全量重采集）
  ├─ /radio-dashboard     24h 校园电台节目单、DJ 设定、缓存播报预览
  ├─ /auth/callback       Supabase OAuth 回调（防 Open Redirect 校验）
  └─ /auth/error          认证错误页

API Routes (14):
  /api/events                     GET: 建筑/窗口事件（含无 endTime 2h 正在进行兜底）
  /api/events/submit              POST: 用户提交事件（需 Supabase Auth）
  /api/events/user                GET: 已审核社区活动 / 当前用户投稿
  /api/buildings                  GET: 所有建筑与别名
  /api/categories                 GET: 活跃事件分类
  /api/comments                   POST/GET: 嵌套评论（含 FK 与归属校验）
  /api/chat                       POST: Signal AI 活动助手（DeepSeek + 内存 IP 限流）
  /api/newscast                   GET: 每日早报查询（日期校验 + limit 边界）
  /api/radio/playlist             GET: 时段音乐随机播放列表
  /api/radio/announce             GET: AI 播报（DeepSeek + DashScope TTS，10min 缓存）
  /api/cron/ingest                GET: 全量数据采集（CRON_SECRET / ADMIN_TOKEN，fail-closed）
  /api/cron/newscast              GET: 每日早报生成（CRON_SECRET / ADMIN_TOKEN，fail-closed）
  /api/admin/stats                GET: 运营统计与匹配率（ADMIN_TOKEN）
  /api/admin/re-ingest/[sourceId] POST: 单源重新采集（ADMIN_TOKEN）
```

## Directory Structure

```
src/
  app/           页面 + 14 个 API 路由
  components/    11 个客户端组件（MapPanel, EventSidebar, SearchPanel, RadioPlayer, NewscastPlayer, ChatWidget, etc.）
  lib/
    time.ts            美东时区 (America/New_York) 精确换算 + 2h 默认持续时间判定
    auth.ts            常量时间鉴权、Open Redirect 防护、安全 URL 校验、HTML 转义、限流器
    prisma.ts          PrismaClient 单例
    types.ts           HeatLevel, BuildingSummary, EventSummary
    events.ts          纯函数热力计算 + 事件窗口查询
    radio.ts           时段检测 + 播放列表 + DeepSeek + DashScope SSE WAV 解码/头修正
    newscast.ts        RSS 解析与实体解码 + NWS 天气 + 分段 TTS WAV 合成 + 时长计算
    ingest/
      service.ts       ingestSource, ingestAllSources（进程内单飞防并发风暴 + 重现恢复 ACTIVE）
      normalizer.ts    模糊匹配建筑（按规范名+旧ID双兜底直接映射 → 缩写前缀 → token 重叠 → 多地点拆分 → Haversine <100m）
      freshness.ts     >1h 新鲜度检查
      *-parser.ts      5 个 parser（heellife, unc-calendar, cpa, ical x2，均带 15s 超时）
    supabase/
      client.ts        createSupabaseBrowser / createSupabaseBrowserOptional
      server.ts        createSupabaseServer
prisma/
  schema.prisma    8 个模型: Building, Event, EventSource, IngestLog, UserProfile, UserEvent, Comment, NewscastEpisode
  seed.ts          171 栋 UNC 建筑 + 5 个 EventSource + 7 条演示事件
public/            GeoJSON (1,236 polygons) + 20 首 CC0 电台音频 + manifest.json
```

## Key Patterns

- **热力等级 T0–T4:** 灰/绿/黄/橙/红 + CSS 呼吸光动画，按 `America/New_York` 午夜计算 `Later Today`，`endTime = null` 的事件仅在开场后 2 小时内计为进行中
- **CLE 标识:** 蓝色 `#339af0` + 光晕 + 虚线边框
- **事件去重:** `sourceId` 唯一约束，ingest 时 upsert；消失的未来事件标 `CANCELLED`，重现时恢复 `ACTIVE`
- **建筑匹配:** 直接映射（按规范名匹配，兼容 CUID 与旧 `bld_xxx` ID）→ 缩写前缀 → 60%+ token 重叠（含停用词保护）→ 多地点 `/` `;` 拆分 → Haversine `<100m` → `undefined` fallback
- **Ingest 保护:** 55s 超时 + 进程内 single-flight 去重 + 各源 15s fetch 超时隔离；GitHub Actions 每小时 `:17` 触发 + Vercel Cron 每日兜底
- **暗色模式 & 时段氛围:** CSS variables 切换 + `AmbienceEngine` 时段滤镜

## Environment Variables

| Variable | Required | Notes |
|----------|----------|-------|
| `DATABASE_URL` | Yes | Supabase session pooler (port 5432) |
| `NEXT_PUBLIC_SUPABASE_URL` | Optional | 用户登录/评论/投稿需要 |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Optional | 用户登录/评论/投稿需要 |
| `ADMIN_TOKEN` | Yes (prod) | 管理端点与手动 cron 认证（`x-admin-token` / `Authorization: Bearer` / `?token=`） |
| `CRON_SECRET` | Optional | Vercel Cron `Authorization: Bearer` 认证 |
| `DEEPSEEK_API_KEY` | Optional | 电台播报、每日早报与 Signal 助手 |
| `DASHSCOPE_API_KEY` | Optional | 阿里 DashScope `qwen3-tts-flash` 语音合成 |
| `SIGNAL_MAP_LOG_UNMATCHED` | Optional | 设为 `"1"` 输出未匹配地点日志 |

## Commands

```bash
npm run typecheck   # tsc --noEmit
npm test            # tsx --test 'src/**/*.test.ts'
npm run build       # next build
npm run ingest      # 手动运行 5 源全量采集
```

## Known Pitfalls

1. **Supabase direct URL 不可用** — 只能用 session pooler (`port 5432`)，不要用 directUrl 或 transaction pooler (`port 6543`)
2. **Prisma `migrations/` 为早期 SQLite 遗留目录** — 生产与本地均使用 `npx prisma db push` 同步 PostgreSQL schema
3. **Prisma `package.json#prisma` seed 配置将在 Prisma 7 废弃** — 未来升级 Prisma 7 时迁移到 `prisma.config.ts`
4. **Leaflet + React Strict Mode** — 地图异步加载 GeoJSON 期间若触发 unmount，须立即注册实例并在 `await` 后检查 `cancelled`（已修复）
5. **`/api/chat` 限流为进程内内存窗口** — Serverless 多实例下为每实例独立窗口，高并发场景后续可切 Redis/Upstash
