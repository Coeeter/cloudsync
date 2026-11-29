-- Run only after the Drizzle Worker is live and rollback to its predecessor is no longer needed.
-- The summary cache, replaced by directory_stats in 0007:
DROP TRIGGER IF EXISTS entries_summary_insert;
DROP TRIGGER IF EXISTS entries_summary_update;
DROP TRIGGER IF EXISTS entries_summary_delete;
DROP TABLE IF EXISTS directory_summaries;
DROP TABLE IF EXISTS directory_summaries_dirty;
-- The global revision lock: the unique name index and the parent and cycle triggers protect the
-- catalog, and finalize guards on its upload row instead.
DROP TRIGGER IF EXISTS entries_revision_insert;
DROP TRIGGER IF EXISTS entries_revision_update;
DROP TRIGGER IF EXISTS entries_revision_delete;
DROP TABLE IF EXISTS revision;
DROP TABLE IF EXISTS assertions;
