ALTER TYPE "StaffRole" ADD VALUE 'CENTRAL_STORE';

CREATE TYPE "IdentifierKind" AS ENUM ('IMEI1', 'IMEI2', 'MAKER_SERIAL');
CREATE TYPE "SerialHoldStatus" AS ENUM ('OPEN', 'RESOLVED');

CREATE TABLE "PurchaseOrder" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "supplierName" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PurchaseOrder_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "PurchaseOrderLine" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "purchaseOrderId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "orderedQty" INTEGER NOT NULL,
    "receivedQty" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PurchaseOrderLine_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PurchaseOrderLine_orderedQty_check" CHECK ("orderedQty" > 0),
    CONSTRAINT "PurchaseOrderLine_receivedQty_check" CHECK ("receivedQty" >= 0 AND "receivedQty" <= "orderedQty")
);

CREATE TABLE "Receipt" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "purchaseOrderId" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "receivedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Receipt_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ReceiptLine" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "receiptId" TEXT NOT NULL,
    "purchaseOrderLineId" TEXT NOT NULL,
    "qty" INTEGER NOT NULL,
    CONSTRAINT "ReceiptLine_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ReceiptLine_qty_check" CHECK ("qty" > 0)
);

CREATE TABLE "UnitIdentifier" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "kind" "IdentifierKind" NOT NULL,
    "value" TEXT NOT NULL,
    "last5" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "UnitIdentifier_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "SerialHold" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "purchaseOrderLineId" TEXT,
    "value" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'RECEIPT',
    "status" "SerialHoldStatus" NOT NULL DEFAULT 'OPEN',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SerialHold_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "Unit" ADD COLUMN "receiptLineId" TEXT;
ALTER TABLE "StockTxn" ADD COLUMN "receiptLineId" TEXT;

CREATE UNIQUE INDEX "PurchaseOrderLine_purchaseOrderId_productId_key" ON "PurchaseOrderLine"("purchaseOrderId", "productId");
CREATE INDEX "PurchaseOrder_companyId_createdAt_idx" ON "PurchaseOrder"("companyId", "createdAt");
CREATE INDEX "PurchaseOrder_companyId_siteId_idx" ON "PurchaseOrder"("companyId", "siteId");
CREATE INDEX "PurchaseOrderLine_companyId_purchaseOrderId_idx" ON "PurchaseOrderLine"("companyId", "purchaseOrderId");
CREATE INDEX "Receipt_companyId_purchaseOrderId_createdAt_idx" ON "Receipt"("companyId", "purchaseOrderId", "createdAt");
CREATE INDEX "ReceiptLine_companyId_receiptId_idx" ON "ReceiptLine"("companyId", "receiptId");
CREATE INDEX "ReceiptLine_purchaseOrderLineId_idx" ON "ReceiptLine"("purchaseOrderLineId");
CREATE UNIQUE INDEX "UnitIdentifier_companyId_value_key" ON "UnitIdentifier"("companyId", "value");
CREATE INDEX "UnitIdentifier_companyId_last5_idx" ON "UnitIdentifier"("companyId", "last5");
CREATE INDEX "UnitIdentifier_unitId_idx" ON "UnitIdentifier"("unitId");
CREATE INDEX "SerialHold_companyId_status_createdAt_idx" ON "SerialHold"("companyId", "status", "createdAt");
CREATE INDEX "SerialHold_purchaseOrderLineId_idx" ON "SerialHold"("purchaseOrderLineId");
CREATE INDEX "StockTxn_receiptLineId_idx" ON "StockTxn"("receiptLineId");

ALTER TABLE "PurchaseOrder" ADD CONSTRAINT "PurchaseOrder_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PurchaseOrder" ADD CONSTRAINT "PurchaseOrder_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PurchaseOrder" ADD CONSTRAINT "PurchaseOrder_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "Staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PurchaseOrderLine" ADD CONSTRAINT "PurchaseOrderLine_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PurchaseOrderLine" ADD CONSTRAINT "PurchaseOrderLine_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "PurchaseOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PurchaseOrderLine" ADD CONSTRAINT "PurchaseOrderLine_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Receipt" ADD CONSTRAINT "Receipt_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Receipt" ADD CONSTRAINT "Receipt_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "PurchaseOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Receipt" ADD CONSTRAINT "Receipt_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Receipt" ADD CONSTRAINT "Receipt_receivedById_fkey" FOREIGN KEY ("receivedById") REFERENCES "Staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ReceiptLine" ADD CONSTRAINT "ReceiptLine_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES "Receipt"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ReceiptLine" ADD CONSTRAINT "ReceiptLine_purchaseOrderLineId_fkey" FOREIGN KEY ("purchaseOrderLineId") REFERENCES "PurchaseOrderLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ReceiptLine" ADD CONSTRAINT "ReceiptLine_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "UnitIdentifier" ADD CONSTRAINT "UnitIdentifier_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "UnitIdentifier" ADD CONSTRAINT "UnitIdentifier_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SerialHold" ADD CONSTRAINT "SerialHold_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SerialHold" ADD CONSTRAINT "SerialHold_purchaseOrderLineId_fkey" FOREIGN KEY ("purchaseOrderLineId") REFERENCES "PurchaseOrderLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Unit" ADD CONSTRAINT "Unit_receiptLineId_fkey" FOREIGN KEY ("receiptLineId") REFERENCES "ReceiptLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StockTxn" ADD CONSTRAINT "StockTxn_receiptLineId_fkey" FOREIGN KEY ("receiptLineId") REFERENCES "ReceiptLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

INSERT INTO "UnitIdentifier" ("id", "companyId", "unitId", "kind", "value", "last5")
SELECT 'uid_' || md5(u."id" || ':identity'), u."companyId", u."id",
       CASE WHEN lower(p."category") = 'mobile' THEN 'IMEI1'::"IdentifierKind" ELSE 'MAKER_SERIAL'::"IdentifierKind" END,
       u."identity", right(u."identity", 5)
FROM "Unit" u
JOIN "Product" p ON p."id" = u."productId"
WHERE NOT u."placeholder"
;

INSERT INTO "UnitIdentifier" ("id", "companyId", "unitId", "kind", "value", "last5")
SELECT 'uid_' || md5(u."id" || ':serial2'), u."companyId", u."id", 'IMEI2'::"IdentifierKind",
       u."serial2", right(u."serial2", 5)
FROM "Unit" u
WHERE NOT u."placeholder" AND u."serial2" IS NOT NULL
;
