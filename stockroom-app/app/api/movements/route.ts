import { NextResponse } from "next/server";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

// POST /api/movements
export async function POST(req: Request) {
  const { item, site, quantity, actor } = await req.json();
  const movement = await prisma.movement.create({
    data: { item, site, quantity, actor },
  });
  return NextResponse.json(movement);
}

// GET /api/movements
export async function GET() {
  const movements = await prisma.movement.findMany({
    orderBy: { createdAt: "desc" },
  });
  return NextResponse.json(movements);
}