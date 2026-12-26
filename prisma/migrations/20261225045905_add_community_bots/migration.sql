-- CreateTable
CREATE TABLE "CommunityBot" (
    "communityId" INTEGER NOT NULL,
    "discordGuildId" TEXT,
    "discordGuildName" TEXT,
    "twitchUserId" TEXT,
    "twitchLogin" TEXT,
    "twitchSubscriptionId" TEXT,
    "expEnabled" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommunityBot_pkey" PRIMARY KEY ("communityId")
);

-- CreateTable
CREATE TABLE "BotAccess" (
    "userId" INTEGER NOT NULL,
    "communityId" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BotAccess_pkey" PRIMARY KEY ("userId","communityId")
);

-- CreateTable
CREATE TABLE "ExpRule" (
    "id" SERIAL NOT NULL,
    "communityId" INTEGER NOT NULL,
    "platform" "AuthProvider" NOT NULL,
    "channelId" TEXT NOT NULL DEFAULT '',
    "channelName" TEXT,
    "amount" INTEGER NOT NULL,
    "waitMinutes" INTEGER NOT NULL DEFAULT 1,
    "enabled" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "ExpRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExpCooldown" (
    "ruleId" INTEGER NOT NULL,
    "accountId" TEXT NOT NULL,
    "countedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ExpCooldown_pkey" PRIMARY KEY ("ruleId","accountId")
);

-- CreateTable
CREATE TABLE "MemberExp" (
    "communityId" INTEGER NOT NULL,
    "platform" "AuthProvider" NOT NULL,
    "accountId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "exp" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "MemberExp_pkey" PRIMARY KEY ("communityId","platform","accountId")
);

-- CreateIndex
CREATE UNIQUE INDEX "CommunityBot_discordGuildId_key" ON "CommunityBot"("discordGuildId");

-- CreateIndex
CREATE UNIQUE INDEX "CommunityBot_twitchUserId_key" ON "CommunityBot"("twitchUserId");

-- CreateIndex
CREATE UNIQUE INDEX "CommunityBot_twitchSubscriptionId_key" ON "CommunityBot"("twitchSubscriptionId");

-- CreateIndex
CREATE UNIQUE INDEX "ExpRule_communityId_platform_channelId_key" ON "ExpRule"("communityId", "platform", "channelId");

-- CreateIndex
CREATE INDEX "MemberExp_platform_accountId_idx" ON "MemberExp"("platform", "accountId");

-- AddForeignKey
ALTER TABLE "CommunityBot" ADD CONSTRAINT "CommunityBot_communityId_fkey" FOREIGN KEY ("communityId") REFERENCES "Community"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BotAccess" ADD CONSTRAINT "BotAccess_userId_communityId_fkey" FOREIGN KEY ("userId", "communityId") REFERENCES "Membership"("userId", "communityId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExpRule" ADD CONSTRAINT "ExpRule_communityId_fkey" FOREIGN KEY ("communityId") REFERENCES "Community"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExpCooldown" ADD CONSTRAINT "ExpCooldown_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "ExpRule"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MemberExp" ADD CONSTRAINT "MemberExp_communityId_fkey" FOREIGN KEY ("communityId") REFERENCES "Community"("id") ON DELETE CASCADE ON UPDATE CASCADE;
