-- Catalog details from Wesee, shown on the Products list.
ALTER TABLE "Frame" ADD COLUMN "weseeId" TEXT;
ALTER TABLE "Frame" ADD COLUMN "material" TEXT;
ALTER TABLE "Frame" ADD COLUMN "frameSize" TEXT;
ALTER TABLE "Frame" ADD COLUMN "frameSpec" TEXT;
ALTER TABLE "Frame" ADD COLUMN "detailsFetchedAt" TIMESTAMP(3);
