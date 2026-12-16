-- CreateEnum
CREATE TYPE "Tracking" AS ENUM ('SERIAL', 'QUANTITY');

-- CreateEnum
CREATE TYPE "UnitState" AS ENUM ('SEALED', 'DEMO', 'OPEN_BOX', 'SOLD', 'FAULTY', 'AT_SERVICE', 'RETURNED');

-- CreateEnum
CREATE TYPE "RunStatus" AS ENUM ('QUEUED', 'RUNNING', 'DONE', 'FAILED');

-- CreateEnum
CREATE TYPE "RowStatus" AS ENUM ('LOADED', 'CORRECTED', 'SKIPPED');

-- CreateTable
CREATE TABLE "Company" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,

    CONSTRAINT "Company_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Site" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "Site_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Product" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "brand" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "ram" INTEGER,
    "storage" INTEGER,
    "colour" TEXT,
    "mrp" DECIMAL(12,2),
    "tracking" "Tracking" NOT NULL,
    "distributor" TEXT,
    "discontinued" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "Product_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Unit" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "identity" TEXT NOT NULL,
    "serial2" TEXT,
    "siteId" TEXT NOT NULL,
    "state" "UnitState" NOT NULL DEFAULT 'SEALED',
    "placeholder" BOOLEAN NOT NULL DEFAULT false,
    "siteGuessed" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "Unit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StockBalance" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "qty" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "StockBalance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StockTxn" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "unitId" TEXT,
    "qty" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "userId" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StockTxn_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LoadRun" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "fileHash" TEXT NOT NULL,
    "status" "RunStatus" NOT NULL DEFAULT 'QUEUED',
    "totalRows" INTEGER NOT NULL DEFAULT 0,
    "loaded" INTEGER NOT NULL DEFAULT 0,
    "corrected" INTEGER NOT NULL DEFAULT 0,
    "skipped" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LoadRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LoadRow" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "rowNo" INTEGER NOT NULL,
    "status" "RowStatus" NOT NULL,
    "modelRaw" TEXT NOT NULL,
    "productKey" TEXT,
    "notes" JSONB NOT NULL,

    CONSTRAINT "LoadRow_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Company_slug_key" ON "Company"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "Site_companyId_code_key" ON "Site"("companyId", "code");

-- CreateIndex
CREATE INDEX "Product_companyId_name_idx" ON "Product"("companyId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "Product_companyId_key_key" ON "Product"("companyId", "key");

-- CreateIndex
CREATE INDEX "Unit_companyId_identity_idx" ON "Unit"("companyId", "identity");

-- CreateIndex
CREATE INDEX "Unit_productId_siteId_state_idx" ON "Unit"("productId", "siteId", "state");

-- CreateIndex
CREATE UNIQUE INDEX "Unit_companyId_identity_key" ON "Unit"("companyId", "identity");

-- CreateIndex
CREATE UNIQUE INDEX "StockBalance_productId_siteId_key" ON "StockBalance"("productId", "siteId");

-- CreateIndex
CREATE INDEX "StockTxn_productId_siteId_createdAt_idx" ON "StockTxn"("productId", "siteId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "StockTxn_companyId_idempotencyKey_key" ON "StockTxn"("companyId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "LoadRow_runId_rowNo_key" ON "LoadRow"("runId", "rowNo");

-- AddForeignKey
ALTER TABLE "Site" ADD CONSTRAINT "Site_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Product" ADD CONSTRAINT "Product_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Unit" ADD CONSTRAINT "Unit_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Unit" ADD CONSTRAINT "Unit_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockBalance" ADD CONSTRAINT "StockBalance_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockBalance" ADD CONSTRAINT "StockBalance_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockTxn" ADD CONSTRAINT "StockTxn_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockTxn" ADD CONSTRAINT "StockTxn_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LoadRow" ADD CONSTRAINT "LoadRow_runId_fkey" FOREIGN KEY ("runId") REFERENCES "LoadRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;
