-- Folder cards show a direct child count and a cover inferred from the nearest descendant image.
-- Computing them walks the subtree, so active folders cache them here. Triggers record every
-- folder whose contents changed; readers mark the cached rows of those folders and their
-- ancestors stale before reading, and a background refresh recomputes stale rows.
-- Trigger bodies cannot use recursive CTEs, hence the two steps.
CREATE TABLE directory_summaries(
 id TEXT PRIMARY KEY, count INTEGER NOT NULL, cover TEXT, stale INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX directory_summaries_stale ON directory_summaries(id) WHERE stale=1;
CREATE TABLE directory_summaries_dirty(id TEXT PRIMARY KEY);
CREATE TRIGGER entries_summary_insert AFTER INSERT ON entries WHEN NEW.parentId IS NOT NULL BEGIN
 INSERT OR IGNORE INTO directory_summaries_dirty VALUES(NEW.parentId);
END;
CREATE TRIGGER entries_summary_update AFTER UPDATE ON entries BEGIN
 INSERT OR IGNORE INTO directory_summaries_dirty SELECT NEW.parentId WHERE NEW.parentId IS NOT NULL;
 INSERT OR IGNORE INTO directory_summaries_dirty SELECT OLD.parentId WHERE OLD.parentId IS NOT NULL;
 INSERT OR IGNORE INTO directory_summaries_dirty SELECT NEW.id WHERE NEW.kind='directory';
END;
CREATE TRIGGER entries_summary_delete AFTER DELETE ON entries BEGIN
 INSERT OR IGNORE INTO directory_summaries_dirty SELECT OLD.parentId WHERE OLD.parentId IS NOT NULL;
 INSERT OR IGNORE INTO directory_summaries_dirty VALUES(OLD.id);
END;
