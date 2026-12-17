-- A worker that lost contact while preparing comes back to "assigned".
CREATE OR REPLACE FUNCTION "jobs_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD."state" IN ('completed', 'failed', 'cancelled') AND NEW."state" <> OLD."state" THEN
      RAISE EXCEPTION 'job_terminal_state' USING ERRCODE = 'check_violation';
    END IF;
    -- The state diagram of docs/05.
    IF NEW."state" <> OLD."state" AND NOT (NEW."state"::text = ANY (CASE OLD."state"
         WHEN 'queued' THEN ARRAY['assigned', 'cancelled']
         WHEN 'assigned' THEN ARRAY['running', 'recovering', 'retrying', 'failed', 'cancelled']
         WHEN 'running' THEN ARRAY['uploading', 'recovering', 'retrying', 'failed', 'cancelled']
         WHEN 'uploading' THEN ARRAY['completed', 'recovering', 'retrying', 'failed', 'cancelled']
         WHEN 'recovering' THEN ARRAY['assigned', 'running', 'uploading', 'retrying', 'cancelled']
         WHEN 'retrying' THEN ARRAY['queued', 'failed', 'cancelled']
         ELSE ARRAY[]::text[] END)) THEN
      RAISE EXCEPTION 'job_transition' USING ERRCODE = 'check_violation';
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
