-- Existing rows are filled in batches by apps/cloud/scripts/backfill-directory-stats.ts.
ALTER TABLE entries ADD COLUMN sortKey TEXT;
CREATE INDEX entries_listing ON entries(parentId,kind,sortKey,id) WHERE deletedAt IS NULL AND deleting=0;
CREATE INDEX entries_pending_sort ON entries(parentId,id) WHERE sortKey IS NULL;
CREATE INDEX entries_cover ON entries(parentId,sortKey,id)
 WHERE kind='file' AND deletedAt IS NULL AND deleting=0 AND thumbnailKey IS NOT NULL AND sortKey IS NOT NULL;

-- Only keyed rows are indexed. The same batched backfill populates the search index.
CREATE VIRTUAL TABLE entry_names USING fts5(normalizedName, content='entries', tokenize='trigram case_sensitive 1');
CREATE TRIGGER entry_names_insert AFTER INSERT ON entries WHEN NEW.sortKey IS NOT NULL BEGIN
  INSERT INTO entry_names(rowid, normalizedName) VALUES(NEW.rowid, NEW.normalizedName);
END;
CREATE TRIGGER entry_names_delete AFTER DELETE ON entries WHEN OLD.sortKey IS NOT NULL BEGIN
  INSERT INTO entry_names(entry_names, rowid, normalizedName) VALUES('delete', OLD.rowid, OLD.normalizedName);
END;
CREATE TRIGGER entry_names_update AFTER UPDATE OF sortKey, normalizedName ON entries
WHEN (OLD.sortKey IS NULL) <> (NEW.sortKey IS NULL) OR OLD.normalizedName IS NOT NEW.normalizedName BEGIN
  INSERT INTO entry_names(entry_names, rowid, normalizedName)
    SELECT 'delete', OLD.rowid, OLD.normalizedName WHERE OLD.sortKey IS NOT NULL;
  INSERT INTO entry_names(rowid, normalizedName)
    SELECT NEW.rowid, NEW.normalizedName WHERE NEW.sortKey IS NOT NULL;
END;
