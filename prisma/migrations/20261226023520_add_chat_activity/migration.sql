-- CreateTable
CREATE TABLE "ChatActivity" (
    "communityId" INTEGER NOT NULL,
    "hour" TIMESTAMP(3) NOT NULL,
    "platform" "AuthProvider" NOT NULL,
    "accountId" TEXT NOT NULL,
    "messages" INTEGER NOT NULL DEFAULT 0,
    "exp" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ChatActivity_pkey" PRIMARY KEY ("communityId","hour","platform","accountId")
);

-- CreateIndex
CREATE INDEX "ChatActivity_platform_accountId_idx" ON "ChatActivity"("platform", "accountId");

-- CreateIndex
CREATE INDEX "ChatActivity_hour_idx" ON "ChatActivity"("hour");

-- AddForeignKey
ALTER TABLE "ChatActivity" ADD CONSTRAINT "ChatActivity_communityId_fkey" FOREIGN KEY ("communityId") REFERENCES "Community"("id") ON DELETE CASCADE ON UPDATE CASCADE;
