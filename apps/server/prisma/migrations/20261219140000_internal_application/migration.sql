-- The application of the console Playground (RH-42, decision P08). It never has API keys.
ALTER TABLE "applications" ADD COLUMN "internal" BOOLEAN NOT NULL DEFAULT false;
CREATE UNIQUE INDEX "applications_one_internal" ON "applications" ("internal") WHERE "internal";
