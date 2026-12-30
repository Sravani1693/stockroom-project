import { PrismaClient } from '@prisma/client';

// Entries on the same item wait for each other. Prisma's defaults (2 s to get a connection, 5 s in all)
// turn a busy moment into failed entries, so let them wait longer.
export const prisma = new PrismaClient({
  transactionOptions: { maxWait: 15_000, timeout: 15_000 },
});
