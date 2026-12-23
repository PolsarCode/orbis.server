-- CreateTable
CREATE TABLE "Game" (
    "id" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "fetchedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Game_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GameList" (
    "key" TEXT NOT NULL,
    "items" JSONB NOT NULL,
    "fetchedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GameList_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "GameChart" (
    "week" TEXT NOT NULL,
    "adult" BOOLEAN NOT NULL,
    "previousWeek" TEXT,
    "entries" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GameChart_pkey" PRIMARY KEY ("week","adult")
);
