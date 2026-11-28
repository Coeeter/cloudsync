-- A folder's child count is a counter kept by triggers in the same transaction as each write,
-- and its cover is a pointer to some file with a thumbnail below it: set when the first one
-- arrives and replaced only when that file leaves. Neither is recomputed from the subtree.
-- Existing folders start empty; apps/cloud/scripts/backfill-directory-stats.ts fills them in
-- batches before a Worker that reads this table is deployed. 0008 drops the summary cache.

CREATE TABLE directory_stats(id TEXT PRIMARY KEY, childCount INTEGER NOT NULL DEFAULT 0, coverId TEXT);
INSERT INTO directory_stats(id) SELECT id FROM entries WHERE kind='directory';

CREATE TRIGGER directory_stats_create AFTER INSERT ON entries WHEN NEW.kind='directory' BEGIN
 INSERT OR IGNORE INTO directory_stats(id) VALUES(NEW.id);
END;
CREATE TRIGGER directory_stats_remove AFTER DELETE ON entries WHEN OLD.kind='directory' BEGIN
 DELETE FROM directory_stats WHERE id=OLD.id;
END;
CREATE TRIGGER directory_stats_child_insert AFTER INSERT ON entries
WHEN NEW.parentId IS NOT NULL AND NEW.deletedAt IS NULL AND NEW.deleting=0 BEGIN
 UPDATE directory_stats SET childCount=childCount+1 WHERE id=NEW.parentId;
END;
CREATE TRIGGER directory_stats_child_delete AFTER DELETE ON entries
WHEN OLD.parentId IS NOT NULL AND OLD.deletedAt IS NULL AND OLD.deleting=0 BEGIN
 UPDATE directory_stats SET childCount=childCount-1 WHERE id=OLD.parentId;
END;
CREATE TRIGGER directory_stats_child_update AFTER UPDATE OF parentId,deletedAt,deleting ON entries BEGIN
 UPDATE directory_stats SET childCount=childCount-1
  WHERE id=OLD.parentId AND OLD.deletedAt IS NULL AND OLD.deleting=0;
 UPDATE directory_stats SET childCount=childCount+1
  WHERE id=NEW.parentId AND NEW.deletedAt IS NULL AND NEW.deleting=0;
END;
