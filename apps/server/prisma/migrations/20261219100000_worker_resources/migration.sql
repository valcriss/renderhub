-- The last resource sample a worker sent, and when the server received it.
ALTER TABLE "workers"
  ADD COLUMN "metrics" JSONB,
  ADD COLUMN "metrics_at" TIMESTAMPTZ(6);
