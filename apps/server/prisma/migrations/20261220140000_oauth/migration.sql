-- Integrated OAuth authorization server (RH-06).
-- What a client may do for one application, listed and revoked from the console.
CREATE TABLE "oauth_grants" (
    "id" VARCHAR(64) NOT NULL,
    "application_id" UUID NOT NULL,
    "client_id" VARCHAR(255) NOT NULL,
    "client_name" VARCHAR(255) NOT NULL,
    "redirect_host" VARCHAR(255) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_used_at" TIMESTAMPTZ(6),
    "revoked_at" TIMESTAMPTZ(6),
    CONSTRAINT "oauth_grants_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "oauth_grants_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "applications"("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "oauth_grants_application_id_idx" ON "oauth_grants" ("application_id");
CREATE INDEX "oauth_grants_client_id_idx" ON "oauth_grants" ("client_id");

-- State of the authorization server. Codes and tokens are found by their SHA-256 only.
CREATE TABLE "oauth_payloads" (
    "model" VARCHAR(40) NOT NULL,
    "id_hash" CHAR(64) NOT NULL,
    "payload" JSONB NOT NULL,
    "grant_id" VARCHAR(64),
    "uid" VARCHAR(255),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6),
    "consumed_at" TIMESTAMPTZ(6),
    CONSTRAINT "oauth_payloads_pkey" PRIMARY KEY ("model", "id_hash")
);
CREATE INDEX "oauth_payloads_grant_id_idx" ON "oauth_payloads" ("grant_id");
CREATE INDEX "oauth_payloads_model_uid_idx" ON "oauth_payloads" ("model", "uid");
CREATE INDEX "oauth_payloads_expires_at_idx" ON "oauth_payloads" ("expires_at");
