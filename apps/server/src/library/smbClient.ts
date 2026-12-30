/**
 * Centralise les opérations d'accès aux sources multimédias SMB.
 * Gère les connexions authentifiées et invitées, la navigation
 * dans les dossiers distants et la récupération des informations
 * sur les fichiers.
 *
 * Assure également la fermeture des connexions en cas d'erreur
 * pendant leur établissement ou leur utilisation.
 */

import { Client } from "smb3-client";

export type SmbAuthentication =
    | {
        mode?: "authenticated";
        username: string;
        password: string;
        domain?: string;
    }
    | {
        mode: "guest";
    };

export type SmbConnectionOptions = SmbAuthentication & {
    host: string;
    port?: number;
};

export async function withSmbClient<T>(
    options: SmbConnectionOptions,
    operation: (client: Client) => Promise<T>
): Promise<T> {
    const authentication = options.mode === "guest"
        ? {
            username: "guest",
            password: "",
            signing: "disabled" as const,
            encryption: "disabled" as const
        }
        : {
            username: options.username,
            password: options.password,
            domain: options.domain ?? "",
            signing: "required" as const,
            encryption: "if-offered" as const
        };

    const client = new Client({
        host: options.host,
        port: options.port ?? 445,
        connectTimeout: 5000,
        requestTimeout: 5000,
        ...authentication
    });

    let result: T;

    try {
        await client.connect();

        result = await operation(client);
    } catch (error) {
        try {
            await client.close();
        } catch {
            // Preserve the original connection or operation error
        }

        throw error;
    }

    await client.close();

    return result;
}

export async function listSmbDirectory(
    options: SmbConnectionOptions,
    path: string
): Promise<string[]> {
    return withSmbClient(options, (client) => {
        return client.readdir(path);
    });
}

export async function getSmbFileInfo(
    options: SmbConnectionOptions,
    path: string
) {
    return withSmbClient(options, (client) => {
        return client.stat(path);
    });
}