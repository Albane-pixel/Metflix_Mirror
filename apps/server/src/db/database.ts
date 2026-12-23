/**
 * Initialise la base de données SQLite, gère sa connexion
 * et la rend accessible aux autres modules du backend.
 */

import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { config } from "../config.js";

let database: DatabaseSync | undefined;

export function initializeDatabase(): DatabaseSync {
    if (database) {
        return database;
    }

    // Create the database directory if it does not exist
    mkdirSync(dirname(config.databasePath), { recursive: true });

    // Open or create the SQLite database
    const connection = new DatabaseSync(config.databasePath);

    try {
        connection.exec("PRAGMA foreign_keys = ON;");
    } catch (error) {
        connection.close();
        throw error;
    }

    database = connection;

    console.log("Database initialized");

    return database;
}

export function getDatabase(): DatabaseSync {
    if (!database) {
        throw new Error("Database is not initialized");
    }

    return database;
}

export function closeDatabase(): void {
    if (database) {
        database.close();
        database = undefined;

        console.log("Database connection closed");
    }
}