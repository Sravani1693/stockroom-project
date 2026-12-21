import { PrismaClient } from "@prisma/client";
const db = new PrismaClient();

export async function seed() {
  await db.movement.deleteMany(); await db.stockCount.deleteMany(); await db.unit.deleteMany();
  await db.product.deleteMany(); await db.user.deleteMany();
  const companyId = "zenmark";
  await db.user.createMany({ data: [
    { id: "staff", companyId, role: "STORE_STAFF", siteIds: ["hz"] },
    { id: "manager", companyId, role: "STORE_MANAGER", siteIds: ["hz"] },
    { id: "admin", companyId, role: "ADMIN", siteIds: ["hz"] },
  ] });
  await db.product.createMany({ data: [
    { id: "cable", companyId, name: "Type-C Cable 1 m", serialTracked: false },
    { id: "phone", companyId, name: "Solara A15 6/128 Blue", serialTracked: true },
  ] });
  await db.movement.create({ data: { companyId, productId: "cable", siteId: "hz", quantity: 10, type: "OPENING", reason: "seed", userId: "admin" } });
  for (const serial of ["356938035643809", "356938035643817"]) {
    const unit = await db.unit.create({ data: { companyId, productId: "phone", siteId: "hz", serial } });
    await db.movement.create({ data: { companyId, productId: "phone", siteId: "hz", unitId: unit.id, quantity: 1, type: "OPENING", reason: "seed", userId: "admin" } });
  }
}

if (require.main === module) seed().then(() => console.log("Sample data loaded")).finally(() => db.$disconnect());
