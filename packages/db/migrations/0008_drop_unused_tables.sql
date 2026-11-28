-- Leftovers no deployed Worker reads once the Drizzle persistence layer is live. CI applies
-- migrations before deploying the Worker, so this ships in a push after that one.
-- The summary cache, replaced by directory_stats in 0007:
DROP TRIGGER entries_summary_insert;
DROP TRIGGER entries_summary_update;
DROP TRIGGER entries_summary_delete;
DROP TABLE directory_summaries;
DROP TABLE directory_summaries_dirty;
-- The global revision lock: the unique name index and the parent and cycle triggers protect the
-- catalog, and finalize guards on its upload row instead.
DROP TRIGGER entries_revision_insert;
DROP TRIGGER entries_revision_update;
DROP TRIGGER entries_revision_delete;
DROP TABLE revision;
DROP TABLE assertions;
