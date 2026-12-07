-- Ross's Chrome extension, version 2 (7 Dec 2026): businesses he saves as people to call, listed in Admin > Leads.
-- geo schema only (like every table here).

-- CreateTable
CREATE TABLE "ExtLead" (
    "id" TEXT NOT NULL,
    "cid" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "website" TEXT,
    "address" TEXT,
    "category" TEXT,
    "rating" DOUBLE PRECISION,
    "reviews" INTEGER,
    "keyword" TEXT,
    "area" TEXT,
    "place" INTEGER,
    "score" INTEGER,
    "flags" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ExtLead_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ExtLead_cid_key" ON "ExtLead"("cid");

-- CreateIndex
CREATE INDEX "ExtLead_createdAt_idx" ON "ExtLead"("createdAt");
