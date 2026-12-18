# DocFlow — local feature handoff

Scope: December 3–17, 2026 dashboard/workflow changes (D35–D45 in `docs/decisions.md`). Everything below was merged to `main` through PR #37 (status updated 18 Dec 2026); see "Status as of 18 Dec 2026" at the end for what is still open.

- History: newest visible events first. Private inbox: retain opened messages, per-recipient unread state, red unread count. Payment proof retention unchanged.
- Phone: manifest, icons, install help; web build verified, no physical-device install test.
- Private message attachments: one optional file, existing type allowlist and 20 MB limit. Migration `apps/api/drizzle/0016_private_attachments.sql`; access follows the message and does not satisfy workflow upload requirements. API integration and Playwright checks passed on isolated fixtures, including byte comparison of inbox and History downloads.
- Phase 3: `packages/shared/src/phase3.ts`, `apps/api/src/engine/phase3-tracker.ts`, `apps/web/src/components/Phase3Clock.tsx`. Uses existing milestone events. Chromium tested India midnight rollover and a frozen inclusive count. Shared and web tracker tests independently rerun successfully; `git diff --check` passed.

- Whole-order QA revisions for new orders: migration `0017_whole_order_qa.sql`. Local browser case: two whole-order returns, Materials then Design, followed by acceptance. Original and full revision tables preserved. Proof: `F:/docflow-local/qa-proof-413ffe4e2c/01-original.png`, `02-revision-1.png`, `03-revision-2.png`; final browser log `accepted-e2e.log` reports 53 passed including setup.

- Production batch handover: template v6, migration `0018_production_handover.sql`. After QA acceptance, complete per-product batch details and associated COAs are required before Phase 3. Separate Marketing and Logistics downloads verified before and after delivery. Earlier templates remain pinned. Final logs and screenshots: `F:/docflow-local/batch-proof-732bf1/`; 129 unit/integration and 54 browser checks passed (including setup). Existing pending upload quota: 40 files / 400 MiB per user.

- Phase 2 Marketing updates (D37): named Marketing can post a comment and optional PDF order-wide or privately. No task or holder change; ordinary QA remains hidden. Migration `0019_marketing_update_files.sql`. Local evidence: `F:/docflow-local/marketing-fcefca4522/RESULTS.md`; 132 workspace tests, final 13-test privacy suite, and 42 Chromium scenarios plus 13 sign-ins passed. Production B2 and physical phones not tested.

- Handoff comments (#7, D38): migration `0020_task_handoff.sql` links a task to the action that handed it over. Only an actionable recipient who can see that event sees its comment above the task. After completion or reassignment, the original remains in Chain/History. Existing tasks without a source are not backfilled. Evidence: `F:/docflow-local/handoff7-proof/`; 133 workspace tests, 55 Chromium checks and an 18-test order-engine rerun passed.

- Final CBM (#2, D39): after buyer confirmation, order viewers can view/download only the accepted CBM under the new rule. Legacy ambiguous records grant no extra access. No migration. Evidence: `F:/docflow-local/cbm39-proof/RESULTS.md`; 134 workspace tests and 55 Chromium checks passed. D39 is documented; protected CLAUDE.md invariant edit was denied and not retried.

- Open-app notification sound (#1, D40): opt-in per account/browser. New assignments and private shares chime once across tabs on dashboard refresh; backlog and muted arrivals do not replay. Proof: `F:/docflow-local/sound40-proof/RESULTS.md`, 136 workspace tests and 56 Chromium checks. No physical-device audio test.

- Overdue reminders (#13, D41): My Work → Notifications lists actionable current assignments older than 120 hours; opening an alert goes to the task and dismisses it for that person and assignment only. Migration `0021_reminder_dismissals.sql`. Evidence: `F:/docflow-local/rem13-bddfa34a/RESULTS.md`; 137 workspace tests and final 58 Chromium checks passed.

- Draft shipping documents (#11): v7 enables individually named sets from Logistics and review by the order's Marketing person only. Existing v6 orders stay pinned. Migration `0022_named_shipping_drafts.sql`. Evidence: `F:/docflow-local/draft11-8ebbbb75/RESULTS.md`; 139 workspace tests and 61 Chromium checks. Separate 1440px desktop and 375px touch-emulated journeys; 768/1280 layout checks.

- Dependency remediation: all seven baseline advisories cleared, with zero findings in full and production audits and both CI audit commands passing. No new audit suppressions. Frozen install, build, types, formatting, 139 workspace tests, 61 Chromium checks and a local scheduled Worker smoke passed; lint 0 errors, 9 unchanged warnings. Evidence: `F:/docflow-local/dependency-remediation-20261204/RESULTS.md`. Desktop and touch-emulated phone verified, no physical phone, Safari or hosted testing.

- Automatic action dates (#12, D43): server records India calendar day at the action; PO date, batch expiry and filters remain editable, historical records and UTC instants unchanged. No migration. Evidence: `F:/docflow-local/date12-47b3f2f9b5/RESULTS.md`; 140 workspace tests (final focused web count), 61 Chromium checks before final tracker-label correction, then corrected-build desktop and phone focused scenarios passed. Both audit gates passed.

- Approver cover (#10, D36): optional cover advances the original operational task and records the real actor as the covered team/slot; personal approval votes, real assignments, and pinned orders remain intact. New v8 orders use sequential Approver 1/2 stages with separate gates. Migration `0023_consolidate_approver_role.sql` verified from 0022 with Head-only, dual-role and Approver-only fixtures. Final evidence: `F:/docflow-local/approver-cover-20261204/`; 145 workspace tests, 63 Chromium checks, separate final action-date desktop/phone scenarios, both audits, typecheck, formatting and build passed; lint 0 errors and 9 warnings.

- Optional new-product artwork (D44): v9 and migration `0024_cbm_artwork.sql`. Named Creator → Design → Regulation → Creator, with clarification and revision loops. All requested products must be accepted for single-file CBM handoff. Only the named Creator, involved teams and Approvers see artwork. Local evidence: `F:/docflow-local/artwork-62374defc305/RESULTS.md`; full Chromium 65 passed, one opt-in date proof skipped, separate desktop/touch artwork scenarios passed. Builds and both audits passed. Confirm live B2 allows `If-None-Match` for authorized artwork downloads before rollout.

PR #33 merged as `21d563269011607e2ee0900ea23889832c43b0de`; hosted API `/healthz` verified `ok` at `21d5632`. Main CI, Pages and cron Worker passed. Hosted Orders: search `TEST-NAMED-V9-` for 21 editable test chains using all nine requested staff; index and next actors: `F:/docflow-local/hosted-named-33-index.md`. No employee sign-in was impersonated for an end-to-end test. Next: owner tests with existing accounts; physical handset installation/Safari not verified. Keep all fixtures; do not reset orders after testers advance them. Separate loopback fixture `http://127.0.0.1:25852/` uses `TEST-V9-`. Do not open terminal windows.

- Artwork in Documents panel (D44 follow-up): merged in PR #34 (`1db77bf`, with CI fix `5623b7d`). Submitted artwork PDFs list in the order's "Documents you can open" by document name and set, with View and Download (`OrderDetail.artworkFiles`, same people as `seesArtwork`: Creator, Approvers, Design, Regulation; no Admin/Marketing). The artwork file link is a plain presigned URL with `?mode=view|download` (no If-None-Match header, so no B2 CORS dependency). The extended API integration test and `cbm-artwork.spec.ts` ran in CI with Postgres before merge.

- Layout fixes: PR #35 (My Work tabs wrap instead of scrolling sideways), PR #36 (order and Masters tab strips wrap; wider approval-gate select), PR #37 (Orders list scrolls instead of clipping columns at 1280–1535px). All merged.

## Status as of 18 Dec 2026

- Branch `chore/remove-head-approver` (pushed, not yet on `main` at the last fetch): `65a6da2` removes the remaining "Head Approver" wording everywhere (D45; legacy IDs `PI_HEAD`/`PAY_HEAD`/`BOL_HEAD`, stage key `head` and DB value `HEAD_APPROVER` stay), and `5633384` bumps vite to 8.3.8 for GHSA-p4f5-76q4-ffq7. Next: open/merge its PR once CI passes.
- Live site: real users exist, but no buyers (companies) or default chains have been set up yet. The owner will add them soon. New orders pin template v9.
- `apps/e2e/playwright.artwork-fixture.ts` is untracked: a local-only Playwright config used on 5 Dec to capture D44 artwork screenshots (needs `ARTWORK_PROOF`, `ARTWORK_SCRATCH` and a local `artwork_ui_*` database; refuses anything else). CI does not use it. Keep it out of commits unless the owner wants the proof runner kept.
- Not verified: physical phone install and Safari.
