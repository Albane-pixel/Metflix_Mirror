/**
 * Centralise la configuration du backend en chargeant les variables
 * d'environnement, en définissant des valeurs par défaut, en validant
 * les paramètres et en les rendant accessibles aux autres modules.
 */

import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";

const envFile = new URL("../.env", import.meta.url);

if (existsSync(envFile)) {
    loadEnvFile(envFile);
}

export const config = {
    host: process.env.HOST ?? "127.0.0.1",
    port: Number(process.env.PORT ?? "3001"),
    wsPath: process.env.WS_PATH ?? "/ws",
    shutdownTimeout: Number(process.env.SHUTDOWN_TIMEOUT ?? "5000"),
    nodeEnv: process.env.NODE_ENV ?? "development"
};

// Validate configuration
if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
    throw new Error("PORT must be an integer between 1 and 65535");
}

if (!config.host.trim()) {
    throw new Error("HOST must not be empty");
}

if (!config.wsPath.startsWith("/") || /[\s?#]/.test(config.wsPath)) {
    throw new Error("WS_PATH must be a valid absolute path");
}

if (!Number.isInteger(config.shutdownTimeout)
    || config.shutdownTimeout < 1
    || config.shutdownTimeout > 2147483647) {
    throw new Error("Invalid SHUTDOWN_TIMEOUT");
}

if (!["development", "production", "test"].includes(config.nodeEnv)) {
    throw new Error("Invalid NODE_ENV");
}