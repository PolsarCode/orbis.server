-- DropIndex
DROP INDEX "ChatActivity_hour_idx";

-- DropIndex
DROP INDEX "ChatActivity_platform_accountId_idx";

-- CreateIndex
CREATE INDEX "ChatActivity_platform_accountId_hour_idx" ON "ChatActivity"("platform", "accountId", "hour");
