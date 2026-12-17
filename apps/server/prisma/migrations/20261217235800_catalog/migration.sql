CREATE TYPE "catalog_kind" AS ENUM ('provider', 'model');
CREATE TYPE "catalog_status" AS ENUM ('draft', 'approved', 'deprecated');

CREATE TABLE "catalog_manifests" (
  "kind" "catalog_kind" NOT NULL,
  "id" VARCHAR(128) NOT NULL,
  "version" VARCHAR(64) NOT NULL,
  "definition" JSONB NOT NULL,
  "status" "catalog_status" NOT NULL DEFAULT 'draft',
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "approved_at" TIMESTAMPTZ(6),
  CONSTRAINT "catalog_manifests_pkey" PRIMARY KEY ("kind", "id", "version")
);

-- What was approved, and what a worker installed from it, never changes nor disappears.
CREATE FUNCTION "catalog_manifests_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."status" <> 'draft' THEN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'catalog_manifest_immutable' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."status" = 'draft' OR (OLD."status" = 'deprecated' AND NEW."status" <> 'deprecated') OR
       (NEW."kind", NEW."id", NEW."version", NEW."definition")
       IS DISTINCT FROM (OLD."kind", OLD."id", OLD."version", OLD."definition") THEN
      RAISE EXCEPTION 'catalog_manifest_immutable' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "catalog_manifests_guard" BEFORE UPDATE OR DELETE ON "catalog_manifests" FOR EACH ROW EXECUTE FUNCTION "catalog_manifests_guard"();
