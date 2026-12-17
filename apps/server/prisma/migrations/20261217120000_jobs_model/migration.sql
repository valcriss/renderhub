-- CreateEnum
CREATE TYPE "worker_kind" AS ENUM ('agent', 'server');

-- CreateEnum
CREATE TYPE "operation_version_status" AS ENUM ('draft', 'published', 'disabled');

-- CreateEnum
CREATE TYPE "job_state" AS ENUM ('queued', 'assigned', 'running', 'uploading', 'recovering', 'retrying', 'completed', 'failed', 'cancelled');

-- CreateEnum
CREATE TYPE "attempt_status" AS ENUM ('active', 'succeeded', 'failed', 'cancelled', 'expired');

-- CreateEnum
CREATE TYPE "asset_state" AS ENUM ('staging', 'ready', 'deleting', 'deleted');

-- CreateTable
CREATE TABLE "applications" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" VARCHAR(128) NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "applications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workers" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "kind" "worker_kind" NOT NULL DEFAULT 'agent',
    "label" VARCHAR(128) NOT NULL,
    "version" VARCHAR(64),
    "last_seen_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "workers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "operations" (
    "id" VARCHAR(128) NOT NULL,
    "provider_id" VARCHAR(128) NOT NULL,
    "default_version" VARCHAR(64),
    "enabled" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "operations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "operation_versions" (
    "operation_id" VARCHAR(128) NOT NULL,
    "version" VARCHAR(64) NOT NULL,
    "definition" JSONB NOT NULL,
    "status" "operation_version_status" NOT NULL DEFAULT 'draft',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "operation_versions_pkey" PRIMARY KEY ("operation_id","version")
);

-- CreateTable
CREATE TABLE "jobs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "application_id" UUID NOT NULL,
    "operation_id" VARCHAR(128) NOT NULL,
    "operation_version" VARCHAR(64) NOT NULL,
    "sequence" BIGSERIAL NOT NULL,
    "state" "job_state" NOT NULL DEFAULT 'queued',
    "parameters" JSONB NOT NULL,
    "external_id" VARCHAR(255),
    "idempotency_key" VARCHAR(255),
    "payload_hash" CHAR(64),
    "progress" DOUBLE PRECISION,
    "cancel_requested" BOOLEAN NOT NULL DEFAULT false,
    "error_code" VARCHAR(64),
    "error_message" VARCHAR(1024),
    "retry_of_job_id" UUID,
    "retry_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ(6),

    CONSTRAINT "jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assets" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "application_id" UUID NOT NULL,
    "origin_job_id" UUID,
    "object_key" VARCHAR(512) NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "content_type" VARCHAR(127) NOT NULL,
    "size_bytes" BIGINT NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "state" "asset_state" NOT NULL DEFAULT 'staging',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "job_inputs" (
    "job_id" UUID NOT NULL,
    "application_id" UUID NOT NULL,
    "name" VARCHAR(128) NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "asset_id" UUID NOT NULL,

    CONSTRAINT "job_inputs_pkey" PRIMARY KEY ("job_id","name","position")
);

-- CreateTable
CREATE TABLE "attempts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "job_id" UUID NOT NULL,
    "worker_id" UUID NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "status" "attempt_status" NOT NULL DEFAULT 'active',
    "lease_hash" CHAR(64) NOT NULL,
    "lease_until" TIMESTAMPTZ(6) NOT NULL,
    "started_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMPTZ(6),
    "error_code" VARCHAR(64),

    CONSTRAINT "attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "job_outputs" (
    "job_id" UUID NOT NULL,
    "application_id" UUID NOT NULL,
    "attempt_id" UUID NOT NULL,
    "name" VARCHAR(128) NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "asset_id" UUID NOT NULL,

    CONSTRAINT "job_outputs_pkey" PRIMARY KEY ("job_id","name","position")
);

-- CreateTable
CREATE TABLE "outbox_events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "type" VARCHAR(64) NOT NULL,
    "job_id" UUID NOT NULL,
    "application_id" UUID NOT NULL,
    "payload" JSONB NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "available_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "published_at" TIMESTAMPTZ(6),
    "publish_attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" VARCHAR(128),

    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "applications_name_key" ON "applications"("name");

-- CreateIndex
CREATE UNIQUE INDEX "operations_id_default_version_key" ON "operations"("id", "default_version");

-- CreateIndex
CREATE UNIQUE INDEX "jobs_sequence_key" ON "jobs"("sequence");

-- CreateIndex
CREATE INDEX "jobs_state_sequence_idx" ON "jobs"("state", "sequence");

-- CreateIndex
CREATE INDEX "jobs_application_id_created_at_id_idx" ON "jobs"("application_id", "created_at", "id");

-- CreateIndex
CREATE UNIQUE INDEX "jobs_id_application_id_key" ON "jobs"("id", "application_id");

-- CreateIndex
CREATE UNIQUE INDEX "jobs_application_id_idempotency_key_key" ON "jobs"("application_id", "idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "assets_object_key_key" ON "assets"("object_key");

-- CreateIndex
CREATE INDEX "assets_application_id_created_at_id_idx" ON "assets"("application_id", "created_at", "id");

-- CreateIndex
CREATE UNIQUE INDEX "assets_id_application_id_key" ON "assets"("id", "application_id");

-- CreateIndex
CREATE INDEX "job_inputs_asset_id_idx" ON "job_inputs"("asset_id");

-- CreateIndex
CREATE UNIQUE INDEX "attempts_job_id_ordinal_key" ON "attempts"("job_id", "ordinal");

-- CreateIndex
CREATE UNIQUE INDEX "attempts_id_job_id_key" ON "attempts"("id", "job_id");

-- CreateIndex
CREATE UNIQUE INDEX "job_outputs_asset_id_key" ON "job_outputs"("asset_id");

-- CreateIndex
CREATE UNIQUE INDEX "job_outputs_asset_id_application_id_key" ON "job_outputs"("asset_id", "application_id");

-- CreateIndex
CREATE INDEX "outbox_events_published_at_available_at_idx" ON "outbox_events"("published_at", "available_at");

-- AddForeignKey
ALTER TABLE "operations" ADD CONSTRAINT "operations_id_default_version_fkey" FOREIGN KEY ("id", "default_version") REFERENCES "operation_versions"("operation_id", "version") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "operation_versions" ADD CONSTRAINT "operation_versions_operation_id_fkey" FOREIGN KEY ("operation_id") REFERENCES "operations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "applications"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_operation_id_operation_version_fkey" FOREIGN KEY ("operation_id", "operation_version") REFERENCES "operation_versions"("operation_id", "version") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_retry_of_job_id_application_id_fkey" FOREIGN KEY ("retry_of_job_id", "application_id") REFERENCES "jobs"("id", "application_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "assets" ADD CONSTRAINT "assets_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "applications"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "assets" ADD CONSTRAINT "assets_origin_job_id_application_id_fkey" FOREIGN KEY ("origin_job_id", "application_id") REFERENCES "jobs"("id", "application_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "job_inputs" ADD CONSTRAINT "job_inputs_job_id_application_id_fkey" FOREIGN KEY ("job_id", "application_id") REFERENCES "jobs"("id", "application_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "job_inputs" ADD CONSTRAINT "job_inputs_asset_id_application_id_fkey" FOREIGN KEY ("asset_id", "application_id") REFERENCES "assets"("id", "application_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "attempts" ADD CONSTRAINT "attempts_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "jobs"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "attempts" ADD CONSTRAINT "attempts_worker_id_fkey" FOREIGN KEY ("worker_id") REFERENCES "workers"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "job_outputs" ADD CONSTRAINT "job_outputs_job_id_application_id_fkey" FOREIGN KEY ("job_id", "application_id") REFERENCES "jobs"("id", "application_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "job_outputs" ADD CONSTRAINT "job_outputs_attempt_id_job_id_fkey" FOREIGN KEY ("attempt_id", "job_id") REFERENCES "attempts"("id", "job_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "job_outputs" ADD CONSTRAINT "job_outputs_asset_id_application_id_fkey" FOREIGN KEY ("asset_id", "application_id") REFERENCES "assets"("id", "application_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_job_id_application_id_fkey" FOREIGN KEY ("job_id", "application_id") REFERENCES "jobs"("id", "application_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "applications"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- Invariants that Prisma cannot express.

ALTER TABLE "jobs"
  ADD CONSTRAINT "jobs_progress_range" CHECK ("progress" BETWEEN 0 AND 100),
  ADD CONSTRAINT "jobs_idempotency_pair" CHECK (("idempotency_key" IS NULL) = ("payload_hash" IS NULL));

ALTER TABLE "attempts"
  ADD CONSTRAINT "attempts_ordinal_positive" CHECK ("ordinal" >= 1),
  ADD CONSTRAINT "attempts_end_matches_status" CHECK (("status" = 'active') = ("ended_at" IS NULL));

ALTER TABLE "assets"
  ADD CONSTRAINT "assets_size_positive" CHECK ("size_bytes" >= 0),
  ADD CONSTRAINT "assets_sha256_format" CHECK ("sha256" ~ '^[a-f0-9]{64}$');

ALTER TABLE "job_inputs" ADD CONSTRAINT "job_inputs_position_positive" CHECK ("position" >= 0);
ALTER TABLE "job_outputs" ADD CONSTRAINT "job_outputs_position_positive" CHECK ("position" >= 0);

-- One running attempt per job and per worker, one canonical result per job.
CREATE UNIQUE INDEX "attempts_one_active_per_job" ON "attempts" ("job_id") WHERE "status" = 'active';
CREATE UNIQUE INDEX "attempts_one_active_per_worker" ON "attempts" ("worker_id") WHERE "status" = 'active';
CREATE UNIQUE INDEX "attempts_one_success_per_job" ON "attempts" ("job_id") WHERE "status" = 'succeeded';

-- FIFO numbers must become visible in the order they are assigned. The lock is
-- held until commit, so a later number can never be committed before an earlier one.
CREATE FUNCTION "jobs_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD."state" IN ('completed', 'failed', 'cancelled') AND NEW."state" <> OLD."state" THEN
      RAISE EXCEPTION 'job_terminal_state' USING ERRCODE = 'check_violation';
    END IF;
    IF (NEW."application_id", NEW."operation_id", NEW."operation_version", NEW."parameters",
        NEW."idempotency_key", NEW."payload_hash", NEW."created_at")
       IS DISTINCT FROM
       (OLD."application_id", OLD."operation_id", OLD."operation_version", OLD."parameters",
        OLD."idempotency_key", OLD."payload_hash", OLD."created_at") THEN
      RAISE EXCEPTION 'job_request_immutable' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT (NEW."state" = 'queued' AND OLD."state" <> 'queued') THEN
      NEW."sequence" := OLD."sequence";
      RETURN NEW;
    END IF;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('renderhub.job_sequence'));
  NEW."sequence" := nextval(pg_get_serial_sequence('jobs', 'sequence'));
  RETURN NEW;
END $$;
CREATE TRIGGER "jobs_guard" BEFORE INSERT OR UPDATE ON "jobs" FOR EACH ROW EXECUTE FUNCTION "jobs_guard"();

CREATE FUNCTION "attempts_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."status" <> 'active' THEN
    RAISE EXCEPTION 'attempt_already_ended' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "attempts_guard" BEFORE UPDATE ON "attempts" FOR EACH ROW EXECUTE FUNCTION "attempts_guard"();

CREATE FUNCTION "assets_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."state" <> 'staging' AND
     (NEW."application_id", NEW."object_key", NEW."sha256", NEW."size_bytes", NEW."content_type")
     IS DISTINCT FROM
     (OLD."application_id", OLD."object_key", OLD."sha256", OLD."size_bytes", OLD."content_type") THEN
    RAISE EXCEPTION 'asset_content_immutable' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."state" <> OLD."state" THEN
    IF NOT ((OLD."state" = 'staging' AND NEW."state" IN ('ready', 'deleting'))
         OR (OLD."state" = 'ready' AND NEW."state" = 'deleting')
         OR (OLD."state" = 'deleting' AND NEW."state" = 'deleted')) THEN
      RAISE EXCEPTION 'asset_state_transition' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."state" = 'deleting' AND EXISTS (
         SELECT 1 FROM "job_inputs" i JOIN "jobs" j ON j."id" = i."job_id"
         WHERE i."asset_id" = OLD."id" AND j."state" NOT IN ('completed', 'failed', 'cancelled')) THEN
      RAISE EXCEPTION 'asset_in_use' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "assets_guard" BEFORE UPDATE ON "assets" FOR EACH ROW EXECUTE FUNCTION "assets_guard"();

-- FOR SHARE makes a concurrent deletion wait until this link is committed.
CREATE FUNCTION "job_asset_link_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE asset_state "asset_state";
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'job_asset_link_immutable' USING ERRCODE = 'check_violation';
  END IF;
  SELECT "state" INTO asset_state FROM "assets" WHERE "id" = NEW."asset_id" FOR SHARE;
  IF asset_state <> 'ready' THEN
    RAISE EXCEPTION 'asset_not_ready' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "job_inputs_guard" BEFORE INSERT OR UPDATE ON "job_inputs" FOR EACH ROW EXECUTE FUNCTION "job_asset_link_guard"();
CREATE TRIGGER "job_outputs_guard" BEFORE INSERT OR UPDATE ON "job_outputs" FOR EACH ROW EXECUTE FUNCTION "job_asset_link_guard"();

-- Checked at commit: outputs only exist for the winning attempt of a completed job.
CREATE FUNCTION "job_outputs_canonical"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
       SELECT 1 FROM "attempts" a JOIN "jobs" j ON j."id" = a."job_id"
       WHERE a."id" = NEW."attempt_id" AND a."status" = 'succeeded' AND j."state" = 'completed') THEN
    RAISE EXCEPTION 'output_not_canonical' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER "job_outputs_canonical" AFTER INSERT ON "job_outputs"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "job_outputs_canonical"();

CREATE FUNCTION "operation_versions_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."status" <> 'draft' AND
     (NEW."status" = 'draft' OR
      (NEW."operation_id", NEW."version", NEW."definition")
      IS DISTINCT FROM (OLD."operation_id", OLD."version", OLD."definition")) THEN
    RAISE EXCEPTION 'operation_version_immutable' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "operation_versions_guard" BEFORE UPDATE ON "operation_versions" FOR EACH ROW EXECUTE FUNCTION "operation_versions_guard"();
