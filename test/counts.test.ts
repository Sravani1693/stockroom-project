// WARNING: clears the tables. Run only against this local practice database.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { app } from "../src/app";
import { db } from "../src/counts";
import { seed } from "../prisma/seed";

let server: ReturnType<typeof app.listen>, url = "";
before(async () => {
  await seed();
  server = app.listen(0);
  url = `http://localhost:${(server.address() as any).port}/api/v1/counts`;
});
after(async () => { server.close(); await db.$disconnect(); });

const post = async (user: string, path: string, body: object) => {
  const r = await fetch(url + path, { method: "POST", headers: { "content-type": "application/json", "x-user-id": user }, body: JSON.stringify(body) });
  return { status: r.status, body: (await r.json()) as any };
};
const cable = (n: number) => post("staff", "", { productId: "cable", siteId: "hz", countedQuantity: n });
const adjustments = () => db.movement.count({ where: { type: "ADJUSTMENT" } });

test("no difference: no approval, no adjustment", async () => {
  const r = await cable(10);
  assert.equal(r.body.status, "NO_DIFFERENCE");
  assert.equal((await post("manager", `/${r.body.id}/approve`, { reason: "miscount" })).status, 409);
  assert.equal(await adjustments(), 0);
});

test("difference: pending until approved, then one adjustment", async () => {
  const r = await cable(8);
  assert.equal(r.body.status, "PENDING");
  assert.equal("systemQty" in r.body, false);
  assert.equal(await adjustments(), 0);
  assert.equal((await post("staff", `/${r.body.id}/approve`, { reason: "miscount" })).status, 403);
  const tries = await Promise.all([1, 2, 3].map(() => post("manager", `/${r.body.id}/approve`, { reason: "miscount" })));
  assert.equal(tries.filter((t) => t.status === 200).length, 1);
  assert.equal(await adjustments(), 1);
});

test("missing phone: manager cannot approve, admin can", async () => {
  const r = await post("staff", "", { productId: "phone", siteId: "hz", serials: ["356938035643809"] });
  assert.equal(r.body.status, "PENDING");
  assert.equal((await post("manager", `/${r.body.id}/approve`, { reason: "theft suspected" })).status, 403);
  assert.equal((await post("admin", `/${r.body.id}/approve`, { reason: "theft suspected" })).status, 200);
  assert.equal(await adjustments(), 2);
});
