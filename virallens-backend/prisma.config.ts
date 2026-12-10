import { defineConfig } from "prisma/config";

// Outside Docker, pick up DATABASE_URL from the repo-root .env (git-ignored).
try {
  process.loadEnvFile("../.env");
} catch {
  // no .env file: rely on the real environment
}

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  // Not env(): `prisma generate` runs at build time, when no database URL exists.
  datasource: { url: process.env.DATABASE_URL },
});
