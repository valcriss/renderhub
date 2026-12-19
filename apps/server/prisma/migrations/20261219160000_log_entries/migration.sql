-- The journal of jobs (RH-44). No foreign keys: entries are purged on their own schedule.
CREATE TABLE "log_entries" (
    "id" BIGSERIAL NOT NULL,
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "level" VARCHAR(8) NOT NULL,
    "source" VARCHAR(16) NOT NULL,
    "job_id" UUID,
    "attempt_id" UUID,
    "worker_id" UUID,
    "code" VARCHAR(96) NOT NULL,
    "message" VARCHAR(500),
    CONSTRAINT "log_entries_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "log_entries_level_check" CHECK ("level" IN ('info', 'warn', 'error'))
);
CREATE INDEX "log_entries_job_id_id_idx" ON "log_entries" ("job_id", "id");
CREATE INDEX "log_entries_worker_id_id_idx" ON "log_entries" ("worker_id", "id");
CREATE INDEX "log_entries_at_idx" ON "log_entries" ("at");

-- Triggers, so that no path that changes a state can forget its entry. They copy
-- error codes only: messages may name local files.
CREATE FUNCTION "log_job_state"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO "log_entries" ("level", "source", "job_id", "code", "message")
    VALUES (
        CASE NEW."state"::text WHEN 'failed' THEN 'error' WHEN 'recovering' THEN 'warn' WHEN 'retrying' THEN 'warn' ELSE 'info' END,
        'job', NEW."id", 'job.' || NEW."state"::text, NEW."error_code"
    );
    RETURN NULL;
END $$;
CREATE TRIGGER "jobs_log_insert" AFTER INSERT ON "jobs" FOR EACH ROW EXECUTE FUNCTION "log_job_state"();
CREATE TRIGGER "jobs_log_update" AFTER UPDATE OF "state" ON "jobs" FOR EACH ROW
    WHEN (OLD."state" IS DISTINCT FROM NEW."state") EXECUTE FUNCTION "log_job_state"();

CREATE FUNCTION "log_attempt_status"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO "log_entries" ("level", "source", "job_id", "attempt_id", "worker_id", "code", "message")
    VALUES (
        CASE NEW."status"::text WHEN 'failed' THEN 'error' WHEN 'expired' THEN 'warn' ELSE 'info' END,
        'attempt', NEW."job_id", NEW."id", NEW."worker_id",
        CASE NEW."status"::text WHEN 'active' THEN 'attempt.started' ELSE 'attempt.' || NEW."status"::text END,
        NEW."error_code"
    );
    RETURN NULL;
END $$;
CREATE TRIGGER "attempts_log_insert" AFTER INSERT ON "attempts" FOR EACH ROW EXECUTE FUNCTION "log_attempt_status"();
CREATE TRIGGER "attempts_log_update" AFTER UPDATE OF "status" ON "attempts" FOR EACH ROW
    WHEN (OLD."status" IS DISTINCT FROM NEW."status") EXECUTE FUNCTION "log_attempt_status"();

CREATE FUNCTION "log_webhook_abandoned"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO "log_entries" ("level", "source", "job_id", "code", "message")
    VALUES ('warn', 'webhook', NEW."job_id", 'webhook.abandoned', NEW."last_error");
    RETURN NULL;
END $$;
CREATE TRIGGER "webhook_deliveries_log" AFTER UPDATE OF "status" ON "webhook_deliveries" FOR EACH ROW
    WHEN (NEW."status" = 'dead' AND OLD."status" IS DISTINCT FROM NEW."status") EXECUTE FUNCTION "log_webhook_abandoned"();
