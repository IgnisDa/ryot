import { migrate } from "drizzle-orm/postgres-js/migrator";
import { getDb } from "./config.server";

export const runMigrations = async () => {
	await migrate(getDb(), { migrationsFolder: "app/drizzle/migrations" });
};
