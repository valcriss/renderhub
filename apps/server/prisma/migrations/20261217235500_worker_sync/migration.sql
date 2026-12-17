ALTER TABLE "workers"
  ADD COLUMN "desired_revision" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "desired_config" JSONB NOT NULL DEFAULT '{}',
  ADD COLUMN "applied_revision" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "inventory" JSONB;
