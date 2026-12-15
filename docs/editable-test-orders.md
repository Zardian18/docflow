# Editable test orders (workflow v9)

These are additional orders in the ordinary DocFlow UI, not a preview or a separate workflow. Search **Orders → `TEST-V9-`** as Priya to see the full index. Sign in as the person listed below to act (`firstname@demo.docflow.test`, using the test site’s existing password). Early Regulation/Design work is reached through the **artwork work** on their dashboard, not by opening a Phase 1 order they cannot see. For case 09 open the Materials component table; the delivery gate is automatic.

## Owner-only seed

Never point this at production. Merging, starting, building and migrating the app do **not** run this command. Use a dedicated migrated v9 test database, existing active demo accounts and the existing **ANM / Al Noor Medical** buyer. Do not reset an existing database or run the empty-DB demo seed against it. Existing buyer slot defaults are not changed; the tests specify order-local slots. No accounts or passwords are created or changed.

1. Independently identify the **test** project/branch, direct host, port and database name from its provisioning record. Separately verify the test site's storage directory or dedicated test bucket. A plausible-looking name alone is not evidence. Do not run if the environment is ambiguous or shared with production.
2. In a one-use process environment provide `NODE_ENV=test`, `GALLERY_DATABASE_URL` (the direct test connection, not a transaction pooler), the test `WEB_ORIGIN` and `TICK_SHARED_SECRET`. For disk storage set `STORAGE_DRIVER=local` and the app’s absolute `LOCAL_STORAGE_DIR`; for object storage set `STORAGE_DRIVER=b2` and the test app’s `B2_ENDPOINT`, `B2_REGION`, `B2_KEY_ID`, `B2_APPLICATION_KEY`, `B2_BUCKET` (dedicated bucket with `test` or `gallery` as a name segment). Keep secrets out of shell history and logs. The command does not load `.env`, use `DATABASE_URL`, run migrations or call a remote app.
3. From the repo root, substitute the **independently verified** host, numeric port and database for `HOST:PORT/DB` below. A remote URL must use `?sslmode=verify-full`; database names require a `test`, `gallery` or `e2e` underscore-delimited segment. Review the dry run first. Only the owner explicitly applies on a shop/test environment after approval.

```sh
pnpm --filter @docflow/api seed:gallery --target HOST:PORT/DB --dry-run
pnpm --filter @docflow/api seed:gallery --target HOST:PORT/DB --apply
```

For the isolated PR 33 loopback PGlite fixture only, verify `RUNTIME.json` identifies the dedicated WASM data directory and matching API file store, then use:

```sh
pnpm --filter @docflow/api seed:gallery --target 127.0.0.1:25850/postgres --local-pglite --dry-run
pnpm --filter @docflow/api seed:gallery --target 127.0.0.1:25850/postgres --local-pglite --apply
```

The special default-database allowance checks for a non-default port, loopback, WASM PostgreSQL and exclusively demo employees. No flags means **no writes**; a missing target is an error. Dry-run is read-only. Apply serializes concurrent seeders and commits the batch in one transaction. An unrelated ref collision aborts it. Repeat apply reports `kept` by the original creation event, even if a tester renamed or advanced the order. It never restores a case to its starting position. For fresh copies use a separate provisioned test database. As with any workflow upload, external file writes are not transactional with PostgreSQL: an interrupted run can leave unreferenced files in the test store.

## Starting points

| Searchable order ref | First person and action |
| --- | --- |
| `TEST-V9-01-ART-CLARIFY` | Sara: answer Design’s question; a second product remains with Design. |
| `TEST-V9-02-ART-REVIEW` | Lina: review the replacement carton and leaflet after a Regulation return. |
| `TEST-V9-03-ART-CREATOR` | Sara: accept or return the revised set after an earlier Creator return. |
| `TEST-V9-04-CBM-RETURN` | Sara: revise the CBM rejected by Marketing, no artwork requested. |
| `TEST-V9-05-PI-ALL` | Arjun: cast the outstanding PI Approver 1 ALL vote after Priya. |
| `TEST-V9-06-PI-ANY` | Vikram or Meera: one PI Approver 2 vote suffices after a rejected PI was revised. |
| `TEST-V9-07-ADVANCE` | Pooja: record the advance and start the production clock. |
| `TEST-V9-08-PARALLEL` | Lina: confirm the revised annexure; two products have independent open work. |
| `TEST-V9-09-LAST-DELIVERY` | Kabir: record the final component delivery to unlock QA. |
| `TEST-V9-10-QA-RETURN` | Neha: fix the returned whole-order component revision and resubmit. |
| `TEST-V9-11-HANDOVER` | Farhan: enter released batch weights and COAs for both products. |
| `TEST-V9-12-INVOICE-RETURN` | Imran: replace the invoice after Marketing requested a correction. |
| `TEST-V9-13-PAY-RESTART` | Pooja: record corrected payment after an approval rejection; deadline running. |
| `TEST-V9-14-SAILING` | Imran: record sailing; compare the invoice-to-sailing tracker before and after. |
| `TEST-V9-15-SHIPPING-RETURN` | Imran: replace the returned named shipping PDF set while tracking remains open. |
| `TEST-V9-16-SHIPPING-REVIEW` | Rohan: review the replacement named set; Logistics can log another checkpoint. |
| `TEST-V9-17-PACK-ART-RETURN` | Lina: return the revised Phase 1 artwork again; use case 02 to test approval from the same starting state. |
| `TEST-V9-18-QA-DESIGN` | Ananya: correct the second whole-order QA revision, now routed to Design. |
| `TEST-V9-19-CONTAINER-RETURN` | Imran: revise the container sizing sent back by Marketing. |
| `TEST-V9-20-DELIVERY` | Tara: record a shipment checkpoint or close delivery after the approved set was sent. |
| `TEST-V9-21-PACKAGING-RETURN` | Ananya: replace the returned Phase 2 packaging artwork for the tablet product. |

All orders use Rohan (Marketing), Sara (Creator), Priya + Arjun (PI Approver 1 ALL), Vikram / Meera (PI Approver 2 ANY), Arjun (Payment Approver 1) and Vikram / Meera (Payment Approver 2 ANY). Distinct stages require distinct decisions. Inspect History for actual actors and returns. Cases 08–16 use ORS Sachets and Paracetamol 500mg Tablets. Cases 12–16 include recorded Production handover data and per-product COAs.

**Timing:** Case 07 opens Tracker A when Accounts verifies the advance. Cases 13/14 have the invoice-confirmed shipping clock running; 15/16 have it stopped by a real sailing action. New open tasks also start fresh holder intervals: leaving one untouched for **more than 120 hours** makes its holder eligible for the ordinary overdue reminder. None of these new cases is backdated or immediately overdue; existing history and audit triggers are never rewritten.
