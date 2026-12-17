ALTER TABLE "workers"
  ADD COLUMN "ready" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "ready_operations" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

CREATE TABLE "queue_settings" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "paused" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "queue_settings_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "queue_settings_single_row" CHECK ("id" = 1)
);
INSERT INTO "queue_settings" ("id") VALUES (1);
