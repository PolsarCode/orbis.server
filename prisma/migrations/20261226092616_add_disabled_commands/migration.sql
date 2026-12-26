-- CreateTable
CREATE TABLE "DisabledCommand" (
    "communityId" INTEGER NOT NULL,
    "platform" "AuthProvider" NOT NULL,
    "name" TEXT NOT NULL,

    CONSTRAINT "DisabledCommand_pkey" PRIMARY KEY ("communityId","platform","name")
);

-- AddForeignKey
ALTER TABLE "DisabledCommand" ADD CONSTRAINT "DisabledCommand_communityId_fkey" FOREIGN KEY ("communityId") REFERENCES "Community"("id") ON DELETE CASCADE ON UPDATE CASCADE;
