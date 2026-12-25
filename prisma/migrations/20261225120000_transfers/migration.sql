CREATE TYPE "TransferStatus" AS ENUM ('DRAFT', 'DISPATCHED', 'RECEIVED');
CREATE TABLE "Transfer" (
  "id" TEXT NOT NULL,
  "companyId" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "fromSiteId" TEXT NOT NULL,
  "toSiteId" TEXT NOT NULL,
  "quantity" INTEGER NOT NULL,
  "receivedQty" INTEGER,
  "serials" TEXT[],
  "status" "TransferStatus" NOT NULL DEFAULT 'DRAFT',
  "note" TEXT,
  "createdById" TEXT NOT NULL,
  "dispatchedById" TEXT,
  "receivedById" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "dispatchedAt" TIMESTAMP(3),
  "receivedAt" TIMESTAMP(3),
  CONSTRAINT "Transfer_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "Transfer_companyId_status_idx" ON "Transfer"("companyId", "status");
