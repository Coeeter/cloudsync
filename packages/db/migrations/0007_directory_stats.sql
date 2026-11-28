-- A folder's child count is a counter kept by triggers in the same transaction as each write,
-- and its cover is a pointer to some file with a thumbnail below it: set when the first one
-- arrives and replaced only when that file leaves. Neither is recomputed from the subtree.
-- This replaces the derived-summary cache, which 0008 drops once no deployed Worker reads it.

CREATE TABLE directory_stats(id TEXT PRIMARY KEY, childCount INTEGER NOT NULL DEFAULT 0, coverId TEXT);
-- childCount counts active children, matching the triggers below; trash views count live. A cover
-- may come from a trashed folder's own subtree, which shares its trash root.
INSERT INTO directory_stats(id,childCount,coverId) SELECT d.id,
 (SELECT COUNT(*) FROM entries e WHERE e.parentId=d.id AND e.deletedAt IS NULL AND e.deleting=0),
 (SELECT e.id FROM entries e WHERE e.parentId=d.id AND e.deleting=0 AND e.trashRootId IS d.trashRootId AND e.thumbnailKey IS NOT NULL LIMIT 1)
FROM entries d WHERE d.kind='directory';
UPDATE directory_stats SET coverId=(
 SELECT s.coverId FROM entries d JOIN entries e ON e.parentId=d.id JOIN directory_stats s ON s.id=e.id
 WHERE d.id=directory_stats.id AND e.deleting=0 AND e.trashRootId IS d.trashRootId AND s.coverId IS NOT NULL LIMIT 1
) WHERE coverId IS NULL;
UPDATE directory_stats SET coverId=(
 SELECT s.coverId FROM entries d JOIN entries e ON e.parentId=d.id JOIN directory_stats s ON s.id=e.id
 WHERE d.id=directory_stats.id AND e.deleting=0 AND e.trashRootId IS d.trashRootId AND s.coverId IS NOT NULL LIMIT 1
) WHERE coverId IS NULL;
UPDATE directory_stats SET coverId=(
 SELECT s.coverId FROM entries d JOIN entries e ON e.parentId=d.id JOIN directory_stats s ON s.id=e.id
 WHERE d.id=directory_stats.id AND e.deleting=0 AND e.trashRootId IS d.trashRootId AND s.coverId IS NOT NULL LIMIT 1
) WHERE coverId IS NULL;
UPDATE directory_stats SET coverId=(
 SELECT s.coverId FROM entries d JOIN entries e ON e.parentId=d.id JOIN directory_stats s ON s.id=e.id
 WHERE d.id=directory_stats.id AND e.deleting=0 AND e.trashRootId IS d.trashRootId AND s.coverId IS NOT NULL LIMIT 1
) WHERE coverId IS NULL;
UPDATE directory_stats SET coverId=(
 SELECT s.coverId FROM entries d JOIN entries e ON e.parentId=d.id JOIN directory_stats s ON s.id=e.id
 WHERE d.id=directory_stats.id AND e.deleting=0 AND e.trashRootId IS d.trashRootId AND s.coverId IS NOT NULL LIMIT 1
) WHERE coverId IS NULL;
UPDATE directory_stats SET coverId=(
 SELECT s.coverId FROM entries d JOIN entries e ON e.parentId=d.id JOIN directory_stats s ON s.id=e.id
 WHERE d.id=directory_stats.id AND e.deleting=0 AND e.trashRootId IS d.trashRootId AND s.coverId IS NOT NULL LIMIT 1
) WHERE coverId IS NULL;
UPDATE directory_stats SET coverId=(
 SELECT s.coverId FROM entries d JOIN entries e ON e.parentId=d.id JOIN directory_stats s ON s.id=e.id
 WHERE d.id=directory_stats.id AND e.deleting=0 AND e.trashRootId IS d.trashRootId AND s.coverId IS NOT NULL LIMIT 1
) WHERE coverId IS NULL;
UPDATE directory_stats SET coverId=(
 SELECT s.coverId FROM entries d JOIN entries e ON e.parentId=d.id JOIN directory_stats s ON s.id=e.id
 WHERE d.id=directory_stats.id AND e.deleting=0 AND e.trashRootId IS d.trashRootId AND s.coverId IS NOT NULL LIMIT 1
) WHERE coverId IS NULL;
UPDATE directory_stats SET coverId=(
 SELECT s.coverId FROM entries d JOIN entries e ON e.parentId=d.id JOIN directory_stats s ON s.id=e.id
 WHERE d.id=directory_stats.id AND e.deleting=0 AND e.trashRootId IS d.trashRootId AND s.coverId IS NOT NULL LIMIT 1
) WHERE coverId IS NULL;
UPDATE directory_stats SET coverId=(
 SELECT s.coverId FROM entries d JOIN entries e ON e.parentId=d.id JOIN directory_stats s ON s.id=e.id
 WHERE d.id=directory_stats.id AND e.deleting=0 AND e.trashRootId IS d.trashRootId AND s.coverId IS NOT NULL LIMIT 1
) WHERE coverId IS NULL;
UPDATE directory_stats SET coverId=(
 SELECT s.coverId FROM entries d JOIN entries e ON e.parentId=d.id JOIN directory_stats s ON s.id=e.id
 WHERE d.id=directory_stats.id AND e.deleting=0 AND e.trashRootId IS d.trashRootId AND s.coverId IS NOT NULL LIMIT 1
) WHERE coverId IS NULL;
UPDATE directory_stats SET coverId=(
 SELECT s.coverId FROM entries d JOIN entries e ON e.parentId=d.id JOIN directory_stats s ON s.id=e.id
 WHERE d.id=directory_stats.id AND e.deleting=0 AND e.trashRootId IS d.trashRootId AND s.coverId IS NOT NULL LIMIT 1
) WHERE coverId IS NULL;
UPDATE directory_stats SET coverId=(
 SELECT s.coverId FROM entries d JOIN entries e ON e.parentId=d.id JOIN directory_stats s ON s.id=e.id
 WHERE d.id=directory_stats.id AND e.deleting=0 AND e.trashRootId IS d.trashRootId AND s.coverId IS NOT NULL LIMIT 1
) WHERE coverId IS NULL;
UPDATE directory_stats SET coverId=(
 SELECT s.coverId FROM entries d JOIN entries e ON e.parentId=d.id JOIN directory_stats s ON s.id=e.id
 WHERE d.id=directory_stats.id AND e.deleting=0 AND e.trashRootId IS d.trashRootId AND s.coverId IS NOT NULL LIMIT 1
) WHERE coverId IS NULL;
UPDATE directory_stats SET coverId=(
 SELECT s.coverId FROM entries d JOIN entries e ON e.parentId=d.id JOIN directory_stats s ON s.id=e.id
 WHERE d.id=directory_stats.id AND e.deleting=0 AND e.trashRootId IS d.trashRootId AND s.coverId IS NOT NULL LIMIT 1
) WHERE coverId IS NULL;
UPDATE directory_stats SET coverId=(
 SELECT s.coverId FROM entries d JOIN entries e ON e.parentId=d.id JOIN directory_stats s ON s.id=e.id
 WHERE d.id=directory_stats.id AND e.deleting=0 AND e.trashRootId IS d.trashRootId AND s.coverId IS NOT NULL LIMIT 1
) WHERE coverId IS NULL;
UPDATE directory_stats SET coverId=(
 SELECT s.coverId FROM entries d JOIN entries e ON e.parentId=d.id JOIN directory_stats s ON s.id=e.id
 WHERE d.id=directory_stats.id AND e.deleting=0 AND e.trashRootId IS d.trashRootId AND s.coverId IS NOT NULL LIMIT 1
) WHERE coverId IS NULL;
UPDATE directory_stats SET coverId=(
 SELECT s.coverId FROM entries d JOIN entries e ON e.parentId=d.id JOIN directory_stats s ON s.id=e.id
 WHERE d.id=directory_stats.id AND e.deleting=0 AND e.trashRootId IS d.trashRootId AND s.coverId IS NOT NULL LIMIT 1
) WHERE coverId IS NULL;
UPDATE directory_stats SET coverId=(
 SELECT s.coverId FROM entries d JOIN entries e ON e.parentId=d.id JOIN directory_stats s ON s.id=e.id
 WHERE d.id=directory_stats.id AND e.deleting=0 AND e.trashRootId IS d.trashRootId AND s.coverId IS NOT NULL LIMIT 1
) WHERE coverId IS NULL;
UPDATE directory_stats SET coverId=(
 SELECT s.coverId FROM entries d JOIN entries e ON e.parentId=d.id JOIN directory_stats s ON s.id=e.id
 WHERE d.id=directory_stats.id AND e.deleting=0 AND e.trashRootId IS d.trashRootId AND s.coverId IS NOT NULL LIMIT 1
) WHERE coverId IS NULL;
UPDATE directory_stats SET coverId=(
 SELECT s.coverId FROM entries d JOIN entries e ON e.parentId=d.id JOIN directory_stats s ON s.id=e.id
 WHERE d.id=directory_stats.id AND e.deleting=0 AND e.trashRootId IS d.trashRootId AND s.coverId IS NOT NULL LIMIT 1
) WHERE coverId IS NULL;
UPDATE directory_stats SET coverId=(
 SELECT s.coverId FROM entries d JOIN entries e ON e.parentId=d.id JOIN directory_stats s ON s.id=e.id
 WHERE d.id=directory_stats.id AND e.deleting=0 AND e.trashRootId IS d.trashRootId AND s.coverId IS NOT NULL LIMIT 1
) WHERE coverId IS NULL;
UPDATE directory_stats SET coverId=(
 SELECT s.coverId FROM entries d JOIN entries e ON e.parentId=d.id JOIN directory_stats s ON s.id=e.id
 WHERE d.id=directory_stats.id AND e.deleting=0 AND e.trashRootId IS d.trashRootId AND s.coverId IS NOT NULL LIMIT 1
) WHERE coverId IS NULL;
UPDATE directory_stats SET coverId=(
 SELECT s.coverId FROM entries d JOIN entries e ON e.parentId=d.id JOIN directory_stats s ON s.id=e.id
 WHERE d.id=directory_stats.id AND e.deleting=0 AND e.trashRootId IS d.trashRootId AND s.coverId IS NOT NULL LIMIT 1
) WHERE coverId IS NULL;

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
