ALTER TYPE "UnitState" ADD VALUE 'WRITTEN_OFF';
CREATE TYPE "CountStatus" AS ENUM ('NO_DIFFERENCE', 'PENDING', 'APPROVED');
CREATE TABLE "StockCount" (
  "id" TEXT NOT NULL,
  "companyId" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "siteId" TEXT NOT NULL,
  "countedQty" INTEGER NOT NULL,
  "systemQty" INTEGER NOT NULL,
  "missing" TEXT[],
  "extra" TEXT[],
  "status" "CountStatus" NOT NULL,
  "countedById" TEXT NOT NULL,
  "approvedById" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "approvedAt" TIMESTAMP(3),
  CONSTRAINT "StockCount_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "StockCount_companyId_status_idx" ON "StockCount"("companyId", "status");
