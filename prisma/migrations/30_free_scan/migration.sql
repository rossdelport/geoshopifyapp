-- The free Tradie Growth Score at rankwithross.com.au/free-scan (13 Dec 2026): one row per person who asked for a score,
-- tied to its map check (HeatmapCheck) and deleted with it. Adds one new table only; nothing else changes.
-- geo schema only (like every table here).

-- CreateTable
CREATE TABLE "FreeScan" (
    "id" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "heatmapId" TEXT NOT NULL,
    "mobile" TEXT NOT NULL,
    "marketingOk" BOOLEAN NOT NULL DEFAULT false,
    "marketingText" TEXT,
    "answers" JSONB,
    "profile" JSONB,
    "website" JSONB,
    "peers" JSONB,
    "ai" JSONB,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "score" INTEGER,
    "pillars" JSONB,
    "scoreVersion" TEXT,
    "scoredAt" TIMESTAMP(3),
    "videoAt" TIMESTAMP(3),
    "bookClickAt" TIMESTAMP(3),
    "bookedAt" TIMESTAMP(3),
    "emailedAt" TIMESTAMP(3),
    "crmStatus" TEXT,
    "crmContactId" TEXT,
    "crmError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FreeScan_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "FreeScan_token_key" ON "FreeScan"("token");

-- CreateIndex
CREATE UNIQUE INDEX "FreeScan_heatmapId_key" ON "FreeScan"("heatmapId");

-- CreateIndex
CREATE INDEX "FreeScan_createdAt_idx" ON "FreeScan"("createdAt");

-- AddForeignKey
ALTER TABLE "FreeScan" ADD CONSTRAINT "FreeScan_heatmapId_fkey" FOREIGN KEY ("heatmapId") REFERENCES "HeatmapCheck"("id") ON DELETE CASCADE ON UPDATE CASCADE;

