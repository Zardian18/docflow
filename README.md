# DocFlow

Export-order tracking for Trident (exporter) and TNS (manufacturer). DocFlow follows each order from the buyer's CBM to delivery in three phases: **Sales and Proforma Invoice**, **Production** and **Logistics and shipment**. Named people (Marketing, Creator, Approvers) and team pools (Regulation, Materials, Design, Production, Accounts, Logistics) work on it through review loops, approval chains with ALL/ANY gates, per-product tasks and component tables. Every action is kept in an append-only history, and three clocks show how long the order and each task have taken. There is no email: people sign in and work from their dashboard (My Work).

This is DocFlow **v2** (`docs/decisions.md` D24). v1, a generic document approval app ending with a CFO, was replaced in October 2026.

- **Web:** React + Vite SPA on Cloudflare Pages, `https://tridentlifeline.pages.dev` (`apps/web`)
- **API:** Fastify + TypeScript in Docker on Render (`apps/api`)
- **Shared:** zod schemas, enums and the workflow templates used by both (`packages/shared`; the workflow itself is `packages/shared/src/template.ts`)
- **Cron worker:** Cloudflare Worker that calls `/internal/tick` every 30 minutes for housekeeping (`infra/cron-worker`)
- **Data:** Postgres on Neon, files on Backblaze B2, nightly encrypted backups by GitHub Actions. No card on file anywhere.

Start with `CLAUDE.md`, then `docs/v2-workflow.md` (the flow), `docs/v2-brief.md` (the owner's requirements, never edited) and `docs/decisions.md` (D24 onward). `docs/URS.md`, the v1 parts of `docs/plan.md` and the screens in `docs/design/` describe v1 and are kept as history and visual style reference only.

**Status:** live, with real users. Requires Node 24+ and pnpm 12 (`corepack enable`). Commands are listed in `CLAUDE.md`; local config goes in a root `.env` (see `.env.example`).
