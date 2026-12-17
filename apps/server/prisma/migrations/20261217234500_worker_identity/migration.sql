ALTER TABLE "workers"
  ADD COLUMN "installation_id" VARCHAR(128),
  ADD COLUMN "os" VARCHAR(128);

CREATE TABLE "enrollment_tokens" (
    "token_hash" CHAR(64) NOT NULL,
    "worker_id" UUID NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "consumed_at" TIMESTAMPTZ(6),

    CONSTRAINT "enrollment_tokens_pkey" PRIMARY KEY ("token_hash")
);

CREATE TABLE "worker_credentials" (
    "prefix" VARCHAR(32) NOT NULL,
    "worker_id" UUID NOT NULL,
    "secret_hash" CHAR(64) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(6),

    CONSTRAINT "worker_credentials_pkey" PRIMARY KEY ("prefix")
);

CREATE INDEX "enrollment_tokens_worker_id_idx" ON "enrollment_tokens"("worker_id");
CREATE INDEX "worker_credentials_worker_id_idx" ON "worker_credentials"("worker_id");
CREATE UNIQUE INDEX "worker_credentials_one_active" ON "worker_credentials" ("worker_id") WHERE "revoked_at" IS NULL;

ALTER TABLE "enrollment_tokens" ADD CONSTRAINT "enrollment_tokens_worker_id_fkey" FOREIGN KEY ("worker_id") REFERENCES "workers"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "worker_credentials" ADD CONSTRAINT "worker_credentials_worker_id_fkey" FOREIGN KEY ("worker_id") REFERENCES "workers"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
