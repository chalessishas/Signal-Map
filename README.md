<div align="center">

# SignalMap

**Real-time campus activity map for UNC Chapel Hill (`hdmap.live`)**

An interactive map showing what is happening across **171 UNC buildings** (1,236 OpenStreetMap footprints) right now — student org events, lectures, performances, athletics, CLE credit sessions, campus AI radio, daily morning briefings, and an AI event assistant — aggregated from 5 live campus sources.

[Getting Started](#getting-started) · [Data Sources](#data-sources) · [Architecture](#architecture) · [API](#api) · [Testing](#testing)

[![Demo Video](https://img.shields.io/badge/Demo-YouTube-red?style=for-the-badge&logo=youtube)](https://youtu.be/GdXsXGQV098)

</div>

---

## Demo

- Live site: **https://hdmap.live**
- Demo video: https://youtu.be/GdXsXGQV098

## Features

- **Interactive Campus Map** — 1,236 OpenStreetMap building footprints mapped to 171 seeded UNC Chapel Hill buildings with fly-to zoom, 3D selection lift, and light/dark themes.
- **Heat-Level System (T0–T4)** — Buildings colored by Eastern Time event urgency (gray → green → amber → orange → red) with breathing glow animations and 2-hour fallback bounds for events without end times.
- **CLE Credit Tracking** — Campus Life Experience credit events highlighted with blue dashed borders and badges.
- **Event Sidebar & Building Search** — Live search across events and building aliases, active category filtering, and community-submitted events.
- **Community Submissions & Nested Comments** — Supabase Auth sign-in for submitting student events (`PENDING` review queue) and posting threaded comments on building detail pages (`/building/[id]`).
- **Campus AI Radio & Ambience (`/radio-dashboard`)** — 4 time-of-day periods (Morning / Daytime / Evening / Night in US Eastern time) with 20 CC0 music tracks, DeepSeek DJ transitions, and DashScope TTS voice synthesis.
- **Tar Heel Morning Brief** — Daily campus briefing aggregating Daily Tar Heel, UNC The Well, Chapelboro RSS feeds, NWS Chapel Hill weather, and today's campus events into a narrated audio broadcast.
- **Signal AI Chat Assistant** — Floating campus assistant answering real-time questions strictly grounded in live + upcoming 48-hour event data.
- **Admin Dashboard (`/admin`)** — Protected operational overview with match-rate stats, per-source re-ingest triggers, and recent ingest logs.

## Getting Started

### Prerequisites

- Node.js 20+
- npm
- PostgreSQL database (Supabase Session Pooler on **port 5432** recommended — Prisma hangs on transaction pooler port `6543`)

### Setup

```bash
git clone https://github.com/chalessishas/Signal-Map.git
cd Signal-Map
npm install
cp .env.example .env
# Fill in DATABASE_URL (and optional Supabase / AI / admin tokens) in .env

# Sync Prisma schema to PostgreSQL
npx prisma db push

# Seed 171 UNC buildings, 5 event sources, and sample events
npx prisma db seed

# Pull live events from all 5 UNC data sources (~30-60s)
npm run ingest

# Start development server
npm run dev
```

Open **http://localhost:3000**.

### Environment Variables

| Variable | Required | Purpose |
|----------|----------|---------|
| `DATABASE_URL` | Yes | PostgreSQL / Supabase Session Pooler connection string (port `5432`) |
| `NEXT_PUBLIC_SUPABASE_URL` | Optional | Supabase project URL (required for user login, submissions, comments) |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Optional | Supabase anon key |
| `ADMIN_TOKEN` | Yes (prod) | Protects `/admin`, `/api/admin/*`, and manual `/api/cron/*` triggers |
| `CRON_SECRET` | Optional | Verifies Vercel Cron `Authorization: Bearer` requests |
| `DEEPSEEK_API_KEY` | Optional | Enables AI radio announcements, Morning Brief scripts, and Signal chat |
| `DASHSCOPE_API_KEY` | Optional | Enables DashScope `qwen3-tts-flash` voice synthesis |
| `SIGNAL_MAP_LOG_UNMATCHED` | Optional | Set `"1"` to log unresolved location strings for normalizer tuning |

## Data Sources

| Source | Parser | Coverage |
|--------|--------|----------|
| [Heel Life](https://heellife.unc.edu) | `HEELLIFE` (Discovery API) | Student org events, CLE-tagged |
| [UNC Events Calendar](https://calendar.unc.edu) | `LOCALIST` (v2 JSON API) | University-wide events & recurring instances |
| [UNC Libraries](https://calendar.lib.unc.edu) | `ICAL_LIBRARIES` (iCal `.ics`) | Workshops, classes, lectures |
| [UNC Athletics](https://move.unc.edu) | `ICAL_ATHLETICS` (iCal `.ics`) | Game schedules |
| [Carolina Performing Arts](https://carolinaperformingarts.org) | `WP_EVENTS` (WP REST + Schema.org) | Performing arts venues |

Automated refresh runs via GitHub Actions (`.github/workflows/hourly-ingest.yml`, hourly at `:17`), Vercel Cron (`vercel.json`, daily fallback + morning brief), and SSR staleness protection (`>1h` single-flight background refresh).

## Architecture

```
src/
├── app/
│   ├── page.tsx                         # SSR map home (Eastern Time heat levels + stale refresh)
│   ├── layout.tsx                       # Root layout (Crimson Pro + Inter fonts)
│   ├── globals.css                      # Dual light/dark theme + time-period ambience + responsive layout
│   ├── building/[id]/page.tsx           # Building detail page (now / upcoming / past + comments)
│   ├── admin/page.tsx                   # Protected admin stats & re-ingest dashboard
│   ├── radio-dashboard/page.tsx         # 24h radio schedule, DJ persona, cached announcement previews
│   ├── auth/callback/route.ts           # Supabase OAuth callback (open-redirect hardened)
│   ├── auth/error/page.tsx              # Auth error fallback
│   └── api/
│       ├── events/route.ts              # GET active + ongoing events in time window
│       ├── events/submit/route.ts       # POST user-submitted event (Supabase Auth)
│       ├── events/user/route.ts         # GET approved community events or current user's submissions
│       ├── buildings/route.ts           # GET all buildings + aliases
│       ├── categories/route.ts          # GET distinct active event categories
│       ├── comments/route.ts            # GET/POST threaded comments on buildings/events
│       ├── chat/route.ts                # POST Signal AI assistant (rate-limited)
│       ├── newscast/route.ts            # GET latest or date-specific Morning Brief episode
│       ├── radio/playlist/route.ts      # GET shuffled period playlist from manifest.json
│       ├── radio/announce/route.ts      # GET 10-min cached AI DJ announcement + WAV audio
│       ├── cron/ingest/route.ts         # GET full ingest (CRON_SECRET / ADMIN_TOKEN)
│       ├── cron/newscast/route.ts       # GET daily Morning Brief generation (CRON_SECRET / ADMIN_TOKEN)
│       └── admin/
│           ├── stats/route.ts           # GET system health & match-rate stats (ADMIN_TOKEN)
│           └── re-ingest/[sourceId]/route.ts # POST single-source re-ingest (ADMIN_TOKEN)
├── components/                          # MapPanel, EventSidebar, SearchPanel, RadioPlayer, NewscastPlayer, ChatWidget, etc.
└── lib/
    ├── time.ts                          # America/New_York DST-safe timezone & live-window helpers
    ├── auth.ts                          # Timing-safe token checks, redirect/URL guards, HTML escape, rate limiter
    ├── events.ts                        # Heat level computation (T0–T4) & building event windows
    ├── radio.ts                         # Time-period detection, DeepSeek DJ host, DashScope SSE WAV decode
    ├── newscast.ts                      # RSS parser, NWS weather, script generation, multi-chunk WAV assembly
    ├── prisma.ts                        # PrismaClient singleton
    └── ingest/                          # Orchestrator, building normalizer, freshness check, 5 source parsers

prisma/
├── schema.prisma                        # 8 models: Building, Event, EventSource, IngestLog, UserProfile, UserEvent, Comment, NewscastEpisode
└── seed.ts                              # 171 UNC buildings + 5 EventSources + 7 demo events

public/
├── buildings.geojson                    # 1,236 OSM building footprints
└── radio/                               # 20 CC0 tracks across 4 periods + manifest.json
```

### Heat Levels

| Level | Condition (US Eastern Time) | Color | Effect |
|-------|-----------------------------|-------|--------|
| T4 | Happening now (`endTime >= now`, or `null` within 2h of start) | Red | 2.5s pulse |
| T3 | Starting within 3 hours | Orange | 3.5s pulse |
| T2 | Starting within 6 hours | Amber | 5s pulse |
| T1 | Starting later today (before 23:59 ET) | Green | 7s glow |
| T0 | No events today | Gray | None |
| CLE | Has active/upcoming CLE credit events | Blue dashed border | — |

## Testing & Verification

```bash
npm run typecheck   # TypeScript strict check (tsc --noEmit)
npm test            # Offline unit test suite (node:test via tsx — zero paid API / DB calls)
npm run build       # Production Next.js build
```

## License

MIT

---

<div align="center">
Built for UNC Chapel Hill
</div>
