/**
 * Recherche les médias déjà reconnus dans la base de données
 * afin d'éviter la création de doublons lors de la reconnaissance.
 */

import { getDatabase } from "./database.js";

export function findMovieId(
    title: string,
    releaseYear: number
): number | null {
    const row = getDatabase().prepare(`
        SELECT id
        FROM media_items
        WHERE type = 'movie'
          AND title COLLATE NOCASE = ?
          AND release_year = ?
        ORDER BY id
        LIMIT 1
    `).get(title, releaseYear);

    return typeof row?.id === "number" ? row.id : null;
}