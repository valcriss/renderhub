ALTER TABLE "outbox_events" ADD COLUMN "delivered_at" TIMESTAMPTZ(6);
CREATE INDEX "outbox_events_undelivered" ON "outbox_events" ("published_at") WHERE "delivered_at" IS NULL;
