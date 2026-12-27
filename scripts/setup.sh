#!/bin/bash
set -e

echo "══════════════════════════════════════"
echo "  SignalMap Setup"
echo "══════════════════════════════════════"
echo ""

# Install dependencies
echo "▸ Installing dependencies..."
npm install

# Environment
if [ ! -f .env ]; then
  cp .env.example .env
  echo "▸ Created .env from .env.example"
  echo "  Please fill in DATABASE_URL (Supabase Session Pooler, port 5432) in .env and re-run."
  exit 1
else
  echo "▸ .env already exists"
fi

# Database
echo "▸ Syncing Prisma schema to PostgreSQL..."
npx prisma db push

echo "▸ Seeding 171 UNC buildings and 5 event sources..."
npx prisma db seed

# Ingest real events
echo ""
echo "▸ Ingesting real events from 5 data sources..."
echo "  (Heel Life, UNC Calendar, Libraries, Athletics, CPA)"
echo "  This may take 30-60 seconds..."
echo ""
npm run ingest

echo ""
echo "══════════════════════════════════════"
echo "  Setup complete!"
echo ""
echo "  Run:  npm run dev"
echo "  Open: http://localhost:3000"
echo "══════════════════════════════════════"
