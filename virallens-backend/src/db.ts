import { PrismaPg } from "@prisma/adapter-pg";
import { config } from "./config.js";
import { Prisma, PrismaClient } from "./generated/prisma/client.js";

export { Prisma };
export type Tx = Prisma.TransactionClient;

export const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: config.DATABASE_URL, max: 10 }),
});

// Embedding width is part of the schema (chunks.embedding is vector(1024)).
export const EMBED_DIMENSIONS = 1024;

/**
 * The schema itself is applied by `prisma migrate deploy` before the server starts.
 * This only repairs state: uploaded files are never written to disk, so a version that
 * was mid-processing when the server stopped can't be resumed. Fail it visibly instead.
 */
export async function recoverInterruptedJobs(): Promise<void> {
  await prisma.document.updateMany({
    where: { status: "processing" },
    data: {
      status: "failed",
      error: "Processing was interrupted by a server restart. Please upload the file again.",
    },
  });
}

export function toVectorLiteral(v: number[]): string {
  return `[${v.join(",")}]`;
}
