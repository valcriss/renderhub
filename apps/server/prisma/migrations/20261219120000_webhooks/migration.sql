CREATE TYPE "webhook_delivery_status" AS ENUM ('pending', 'delivered', 'dead');

-- The secret is stored encrypted with a key that is not in the database.
CREATE TABLE "webhook_configs" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "application_id" UUID NOT NULL,
  "url" VARCHAR(2048) NOT NULL,
  "encrypted_secret" VARCHAR(512) NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "status_changes" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "webhook_configs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "webhook_configs_application_id_fkey" FOREIGN KEY ("application_id")
    REFERENCES "applications"("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "webhook_configs_application_id_key" ON "webhook_configs"("application_id");

-- One row per event to send; the body is fixed, so every try says the same thing.
CREATE TABLE "webhook_deliveries" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "event_id" UUID NOT NULL,
  "application_id" UUID NOT NULL,
  "job_id" UUID NOT NULL,
  "type" VARCHAR(64) NOT NULL,
  "body" TEXT NOT NULL,
  "status" "webhook_delivery_status" NOT NULL DEFAULT 'pending',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "next_attempt_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "last_status_code" INTEGER,
  "last_error" VARCHAR(64),
  "duration_ms" INTEGER,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "delivered_at" TIMESTAMPTZ(6),
  CONSTRAINT "webhook_deliveries_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "webhook_deliveries_event_id_fkey" FOREIGN KEY ("event_id")
    REFERENCES "outbox_events"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "webhook_deliveries_application_id_fkey" FOREIGN KEY ("application_id")
    REFERENCES "applications"("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "webhook_deliveries_event_id_key" ON "webhook_deliveries"("event_id");
CREATE INDEX "webhook_deliveries_status_next_attempt_at_idx" ON "webhook_deliveries"("status", "next_attempt_at");
CREATE INDEX "webhook_deliveries_application_id_created_at_idx" ON "webhook_deliveries"("application_id", "created_at");
