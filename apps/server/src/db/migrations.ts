/**
 * Détecte et exécute les migrations SQL de la base de données.
 * Enregistre les migrations déjà appliquées afin d'éviter
 * de les exécuter plusieurs fois.
 */

import { readdirSync, readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";

export function runMigrations(database: DatabaseSync): void {
    // Create migration history table
    database.exec(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
            name TEXT PRIMARY KEY NOT NULL,
            applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
    `);

    const migrationsDirectory = new URL("./migrations/", import.meta.url);

    // Retrieve SQL migration files in alphabetical order
    const migrationFiles = readdirSync(migrationsDirectory)
        .filter((file) => file.endsWith(".sql"))
        .sort();

    const checkMigration = database.prepare(
        "SELECT name FROM schema_migrations WHERE name = ?"
    );

    const registerMigration = database.prepare(
        "INSERT INTO schema_migrations (name) VALUES (?)"
    );

    for (const file of migrationFiles) {
        database.exec("BEGIN IMMEDIATE;");

        try {
            // Skip already applied migrations
            if (checkMigration.get(file)) {
                database.exec("COMMIT;");
                continue;
            }

            // Read and execute the migration
            const sql = readFileSync(
                new URL(file, migrationsDirectory),
                "utf8"
            );

            database.exec(sql);

            // Register the migration
            registerMigration.run(file);

            database.exec("COMMIT;");

            console.log(`Migration applied: ${file}`);
        } catch (error) {
            database.exec("ROLLBACK;");

            throw new Error(`Migration failed: ${file}`, {
                cause: error
            });
        }
    }
}