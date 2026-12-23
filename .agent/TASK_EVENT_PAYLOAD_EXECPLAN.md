# Upgrade saved results with task event IDs

This living plan follows `.agent/PLANS.md`.

## Purpose / Big Picture

Studio should open databases and bundled examples written before task events gained required IDs. The simulator should also return old successful job outcomes with IDs and retain its storage accounting across restart.

## Progress

- [x] (2026-12-13 16:12Z) Reproduced both startup failures in `TestAppRoundtrip` and traced the historical format.
- [x] (2026-12-13 16:14Z) Registered payload version 2 for Studio results and simulator outcomes, and wrote the simulator's transactional migration.
- [x] (2026-12-13 16:15Z) Verified startup, migrated outcomes, and backups with 25 focused tests. Pyright reported zero issues.
- [x] (2026-12-13 16:16Z) Verified all nine bundled views. Corrected two additional tests found by the full suite.
- [x] (2026-12-13 16:17Z) Confirmed 297 tests and 103 subtests passed, and all persistence modules met the coverage gate.

## Surprises & Discoveries

Studio validates the bundled snapshot before publishing a new default database. Version 1 results contain contiguous task histories ending at terminal events. They have no original task UUIDs. The full suite also found a metrics fixture without the required field and a seed reproducibility test that compared independently generated UUIDs. Simulator startup verifies the byte size of each stored result against the job's counters, so upgrading the loaded JSON alone would invalidate legacy job rows.

## Decision Log

- Decision: Derive stable synthetic UUIDs per legacy task history and leave existing UUIDs intact. The terminal boundaries preserve task grouping and the old payload cannot recover its original UUIDs. 2026-12-13 / Codex.
- Decision: Upgrade Studio result JSON in memory and persist new writes as version 2. SHA-verified bundled snapshots and physical storage accounting can stay at their stored representation. Rewrite simulator outcomes in schema migration 3 to update sizes and job totals atomically. 2026-12-13 / Codex.

## Context and Orientation

`src/value_stream/simulation/simulation.py` produces flattened task event histories. `src/value_stream/service/persistence/payloads.py` runs payload upgrades before Pydantic validation. `src/value_stream/app/sqlite_storage.py` stores raw results, and `src/value_stream/service/persistence/job_store.py` stores outcomes with nested results. `SqliteDatabase.open()` in `src/value_stream/service/persistence/database.py` validates the old database, backs it up before advancing its SQLite schema, and validates again before commit.

## Plan of Work

Create shared version 1 to version 2 result and outcome upgrade functions in the service persistence package. Give the application result kind and simulator outcome kind independent version 2 registrations. Make simulator preflight compute legacy result sizes with the absent fields excluded, then handle payload, model byte count and owning job byte count together in schema migration 3. Extend the round-trip and job store tests and write the migration procedure in `docs/persistence.md`.

## Concrete Steps

From the repository root run `.venv/bin/python -m pytest -o addopts='' -q tests/integration/test_app_roundtrip.py tests/unit/service/test_sqlite_job_store.py`. Then run the full `tests` directory with the same invocation.

## Validation and Acceptance

The seed test compares task groups using their first appearance in each execution so it still checks reproducible task structure. The existing default-data round trip must pass with a fresh copy of the bundled database. A fabricated version 1 simulator database must open, preserve the job and cursor, return stable task IDs grouped by terminal event, update stored sizes, and retain its historical outcome in a verified backup. A second startup should return the same IDs and need no backup.

## Idempotence and Recovery

Studio upgrades in memory whenever a version 1 result is read. The simulator only rewrites version 1 outcomes inside the manager's migration transaction. Its verified backup remains available after success or rollback.

## Artifacts and Notes

The application bundle has version 1 result payloads and reproduces the startup failure without a new binary fixture.

## Interfaces and Dependencies

Use `PayloadRegistry.register(kind, model, version=2, upgrades={1: upgrade})` and append `Migration(3, ...)` to the simulator schema. Use the SQLite connection provided by the database manager for all rewrite operations.

## Outcomes & Retrospective

Studio opens the existing bundled database and reads legacy results with stable task IDs. The simulator rewrites retained version 1 outcomes at startup, preserves job and cursor identity, and retains a verified copy of the old payloads. The migration procedure is documented in `docs/persistence.md`. The full Python suite, persistence coverage gate, Pyright and bundled example verification passed.
