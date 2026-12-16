-- Frame Material / Size / Spec as typed into the feed sheet (override the Wesee values).
ALTER TABLE "Frame" ADD COLUMN "feedMaterial" TEXT;
ALTER TABLE "Frame" ADD COLUMN "feedFrameSize" TEXT;
ALTER TABLE "Frame" ADD COLUMN "feedFrameSpec" TEXT;
