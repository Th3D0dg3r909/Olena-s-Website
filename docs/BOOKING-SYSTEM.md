# Booking system: data model, migration and rollback

## Data model

All data lives in the SQLite database at `DATABASE_PATH`.

| Table / column | Purpose |
| --- | --- |
| `bookings.duration` | Treatment minutes, stored when the appointment is made (existing). |
| `bookings.buffer` | Preparation minutes after the treatment, stored when the appointment is made (existing column, formerly "cleanup"). |
| `bookings.source` | **New.** `online` (website) or `manual` (entered by Olena). Empty for appointments made before this change. |
| `treatment_settings` | **New.** One row per treatment: `service_id`, `duration`, `preparation`, `method` (`online` / `whatsapp`), `updated_at`. Changed in the planner under Treatment settings. |
| `service_buffers` | Former cleanup minutes per treatment. Kept unchanged and still read for treatments without a `treatment_settings` row. |
| `settings.treatment_settings_v1` | Marks that the one-time migration has run. |

A treatment's effective settings come from its `treatment_settings` row. Without a row, it keeps its previous behaviour: WhatsApp request, the earlier cleanup time (the `service_buffers` override, or 5 minutes for brows and lashes and 15 for other treatments), and the planner marks it **Needs review**. Names, descriptions and prices stay in `services.json`. When Olena changes a duration, the website shows "<duration> min" instead of the original label.

## Availability

An appointment reserves `start + duration + preparation`. Start times are every 15 minutes on Tuesday, Thursday and Saturday from 10:00 to 19:00 (Europe/Amsterdam), and the reserved period must end by 21:00. A start time is free when its reserved period does not overlap any other non-cancelled appointment. Online bookings also avoid blocked hours and cover the next 28 days; Olena can add appointments up to a year ahead, also in blocked time. Bookings are written in a single SQLite transaction (`BEGIN IMMEDIATE`) that re-checks availability. A unique index on start time stops simultaneous double bookings. Rescheduling keeps the appointment's stored duration and preparation.

## Migration (runs automatically at startup)

1. If the migration has not run yet and the database already holds appointments or cleanup settings, it is copied to `<DATABASE_PATH>.backup-<YYYY-MM-DD>-before-treatment-settings` with `VACUUM INTO`, before any table changes. An existing backup file is never overwritten.
2. The `treatment_settings` table and the `bookings.source` column are added.
3. For every treatment whose duration is in the approved table, a row with the approved preparation time and method is inserted with `INSERT OR IGNORE`, so rows Olena has already saved are never overwritten and no duplicates arise.
4. `settings.treatment_settings_v1` is recorded; restarts skip steps 1 and 3.

Existing appointments, their reserved times and client details are not changed. The migration is repeatable: removing the marker and restarting only inserts rows that are missing.

The backup holds client names and phone numbers. Delete it after the new version has been checked (File Manager, next to the database file), because the automatic 12-month clean-up does not cover it.

## Rollback

- **Code:** revert the merge commit on `main` (or redeploy the previous commit in Hostinger). The previous version ignores `treatment_settings` and `bookings.source` and keeps working with `service_buffers`, so no database change is needed.
- **Data, only if needed:** stop the app, replace the database file with the backup made in step 1, and start the previous version. Appointments made after the migration are not in that backup; export or note them first.
