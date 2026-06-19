import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema.js";

const connectionString = process.env.DATABASE_URL ?? "postgres://smriti:smriti@localhost:5432/smriti";
const client = postgres(connectionString);
export const db = drizzle(client, { schema });

export * from "./schema.js";
