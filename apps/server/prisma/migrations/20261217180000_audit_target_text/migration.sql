-- Operation versions are identified by "id@version", not by a UUID.
ALTER TABLE "audit_events" ALTER COLUMN "target_id" TYPE VARCHAR(200);
