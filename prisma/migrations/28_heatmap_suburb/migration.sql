-- The free Google Maps check (/visibility), Ross 6 Dec 2026: a business that hides its address on Google is asked
-- which suburb it's based in, and its map starts there. geo schema only (like every table here).

-- AlterTable
ALTER TABLE "HeatmapCheck" ADD COLUMN "suburb" TEXT;
