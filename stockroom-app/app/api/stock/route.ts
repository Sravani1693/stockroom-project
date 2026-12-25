import { NextResponse } from "next/server";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

// GET /api/stock - SUM of all movements
export async function GET() {
  const stock = await prisma.movement.groupBy({
    by: ["item", "site"],
    _sum: { quantity: true },
  });

  const result = stock.map((s) => ({
    item: s.item,
    site: s.site,
    stock: s._sum.quantity ?? 0,
  }));

  return NextResponse.json(result);
}