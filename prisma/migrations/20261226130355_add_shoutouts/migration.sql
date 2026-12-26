-- CreateEnum
CREATE TYPE "ShoutoutAudience" AS ENUM ('everyone', 'affiliate', 'partner');

-- CreateTable
CREATE TABLE "Shoutout" (
    "communityId" INTEGER NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "message" TEXT NOT NULL,
    "audience" "ShoutoutAudience" NOT NULL DEFAULT 'affiliate',
    "cooldownHours" INTEGER NOT NULL DEFAULT 12,
    "skip" TEXT[],

    CONSTRAINT "Shoutout_pkey" PRIMARY KEY ("communityId")
);

-- CreateTable
CREATE TABLE "ShoutoutSent" (
    "communityId" INTEGER NOT NULL,
    "accountId" TEXT NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ShoutoutSent_pkey" PRIMARY KEY ("communityId","accountId")
);

-- CreateIndex
CREATE INDEX "ShoutoutSent_sentAt_idx" ON "ShoutoutSent"("sentAt");

-- AddForeignKey
ALTER TABLE "Shoutout" ADD CONSTRAINT "Shoutout_communityId_fkey" FOREIGN KEY ("communityId") REFERENCES "Community"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShoutoutSent" ADD CONSTRAINT "ShoutoutSent_communityId_fkey" FOREIGN KEY ("communityId") REFERENCES "Community"("id") ON DELETE CASCADE ON UPDATE CASCADE;
