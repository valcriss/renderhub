-- Signed versions of the agent and their deployment to workers (RH-45).
CREATE TABLE "agent_releases" (
    "version" VARCHAR(64) NOT NULL,
    "manifest" VARCHAR(4096) NOT NULL,
    "signature" VARCHAR(128) NOT NULL,
    "complete" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "agent_releases_pkey" PRIMARY KEY ("version")
);
CREATE TABLE "agent_deployments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "worker_id" UUID NOT NULL,
    "version" VARCHAR(64) NOT NULL,
    "status" VARCHAR(16) NOT NULL DEFAULT 'pending',
    "error_code" VARCHAR(64),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "agent_deployments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "agent_deployments_status_check" CHECK ("status" IN
        ('pending', 'downloading', 'installing', 'succeeded', 'rolled_back', 'failed', 'cancelled')),
    CONSTRAINT "agent_deployments_worker_id_fkey" FOREIGN KEY ("worker_id") REFERENCES "workers"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "agent_deployments_version_fkey" FOREIGN KEY ("version") REFERENCES "agent_releases"("version") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "agent_deployments_worker_id_created_at_idx" ON "agent_deployments" ("worker_id", "created_at");
-- A worker drains for one version at a time.
CREATE UNIQUE INDEX "agent_deployments_one_open" ON "agent_deployments" ("worker_id")
    WHERE "status" IN ('pending', 'downloading', 'installing');
