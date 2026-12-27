-- History is local and is erased with the owning note. Never infer historical
-- provenance from titles or current chat contents.
CREATE TABLE note_revisions(
 revision INTEGER PRIMARY KEY, note_id TEXT NOT NULL REFERENCES brain_notes(id) ON DELETE CASCADE,
 title TEXT NOT NULL, body TEXT NOT NULL, at INTEGER NOT NULL, reason TEXT NOT NULL,
 prior INTEGER, origin TEXT
) STRICT;
CREATE INDEX note_history ON note_revisions(note_id, revision DESC);
INSERT INTO note_revisions(note_id,title,body,at,reason) SELECT id,title,body,updated_at,'Baseline' FROM brain_notes;
CREATE TABLE note_events(event TEXT PRIMARY KEY,note_id TEXT NOT NULL REFERENCES brain_notes(id) ON DELETE CASCADE,
 revision INTEGER NOT NULL, origin TEXT) STRICT;
CREATE TABLE note_connections(owner TEXT NOT NULL REFERENCES brain_notes(id) ON DELETE CASCADE,
 neighbor TEXT NOT NULL, revision INTEGER NOT NULL, PRIMARY KEY(owner,neighbor,revision)) STRICT;
CREATE TABLE note_privacy(note_id TEXT PRIMARY KEY REFERENCES brain_notes(id) ON DELETE CASCADE) STRICT;
CREATE TRIGGER note_record_insert AFTER INSERT ON brain_notes BEGIN
 INSERT INTO note_revisions(note_id,title,body,at,reason) VALUES(new.id,new.title,new.body,new.updated_at,'Created');
END;
CREATE TRIGGER note_record_update AFTER UPDATE OF title,body ON brain_notes
WHEN new.title<>old.title OR new.body<>old.body BEGIN
 INSERT INTO note_revisions(note_id,title,body,at,reason,prior)
 SELECT new.id,new.title,new.body,new.updated_at,'Edited',max(revision) FROM note_revisions WHERE note_id=new.id;
 DELETE FROM rag_embeddings WHERE node_id=new.id;
END;
CREATE TRIGGER note_record_delete BEFORE DELETE ON brain_notes BEGIN
 DELETE FROM note_connections WHERE neighbor=old.id OR owner=old.id;
 DELETE FROM note_events WHERE note_id=old.id;
 DELETE FROM note_revisions WHERE note_id=old.id;
 DELETE FROM note_privacy WHERE note_id=old.id;
END;
