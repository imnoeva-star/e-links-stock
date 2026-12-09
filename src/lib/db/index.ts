import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "./schema";

const globalForDb = globalThis as unknown as {
  sqlClient?: ReturnType<typeof postgres>;
  database?: ReturnType<typeof drizzle<typeof schema>>;
};

function getConnection() {
  if (globalForDb.database && globalForDb.sqlClient) {
    return { client: globalForDb.sqlClient, db: globalForDb.database };
  }
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not configured.");
  const client = postgres(url, {
    max: 5,
    idle_timeout: 20,
    connect_timeout: 10,
    prepare: false,
  });
  const database = drizzle(client, { schema });
  globalForDb.sqlClient = client;
  globalForDb.database = database;
  return { client, db: database };
}

export const db = new Proxy({} as ReturnType<typeof drizzle<typeof schema>>, {
  get(_target, property) {
    const database = getConnection().db;
    const value = Reflect.get(database, property, database);
    return typeof value === "function" ? value.bind(database) : value;
  },
});

export const sqlClient = new Proxy({} as ReturnType<typeof postgres>, {
  get(_target, property) {
    const client = getConnection().client;
    const value = Reflect.get(client, property, client);
    return typeof value === "function" ? value.bind(client) : value;
  },
});
