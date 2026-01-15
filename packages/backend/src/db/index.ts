import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema.js";
import { config } from "../config/index.js";

const connectionString = config.database.url;

if (!connectionString) {
  throw new Error("DATABASE_URL environment variable is required");
}

// Connection for queries
const queryClient = postgres(connectionString, {
  max: config.database.poolSize,
  idle_timeout: 20,
  connect_timeout: 10,
});

export const db = drizzle(queryClient, { schema });

// Export schema for type inference
export * from "./schema.js";
export type Database = typeof db;

