-- Voice profiles of an application, cloned from a recording with a recorded consent (RH-28).
CREATE TABLE "voice_profiles" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "application_id" UUID NOT NULL,
    "name" VARCHAR(128) NOT NULL,
    "language" VARCHAR(16) NOT NULL,
    "reference_asset_id" UUID NOT NULL,
    "reference_text" VARCHAR(1000) NOT NULL,
    "consent_by" VARCHAR(255) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "disabled_at" TIMESTAMPTZ(6),
    CONSTRAINT "voice_profiles_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "voice_profiles_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "applications"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "voice_profiles_reference_asset_id_application_id_fkey" FOREIGN KEY ("reference_asset_id", "application_id") REFERENCES "assets"("id", "application_id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "voice_profiles_application_id_name_key" ON "voice_profiles" ("application_id", "name");
CREATE INDEX "voice_profiles_reference_asset_id_idx" ON "voice_profiles" ("reference_asset_id");
