import { defineConfig } from "drizzle-kit";
import { loadEnvConfig } from "@next/env";

loadEnvConfig(process.cwd());

export default defineConfig({
  schema: "./src/lib/db/schema.ts",
  out: "./drizzle",
  dialect: "postgresql",
  ...((process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL)
    ? { dbCredentials: { url: process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL! } }
    : {}),
});
