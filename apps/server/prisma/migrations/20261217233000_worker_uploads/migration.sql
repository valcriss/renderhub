CREATE TABLE "worker_uploads" (
    "asset_id" UUID NOT NULL,
    "attempt_id" UUID NOT NULL,
    "output_name" VARCHAR(128) NOT NULL,
    "multipart_id" VARCHAR(1024),
    "verified_at" TIMESTAMPTZ(6),

    CONSTRAINT "worker_uploads_pkey" PRIMARY KEY ("asset_id")
);

CREATE INDEX "worker_uploads_attempt_id_idx" ON "worker_uploads"("attempt_id");

ALTER TABLE "worker_uploads" ADD CONSTRAINT "worker_uploads_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "assets"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "worker_uploads" ADD CONSTRAINT "worker_uploads_attempt_id_fkey" FOREIGN KEY ("attempt_id") REFERENCES "attempts"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
