-- CreateTable
CREATE TABLE "admin_accounts" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "login" VARCHAR(128) NOT NULL,
    "password_hash" VARCHAR(512) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "admin_accounts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "admin_accounts_singleton" CHECK ("id" = 1)
);

-- CreateIndex
CREATE UNIQUE INDEX "admin_accounts_login_key" ON "admin_accounts"("login");

