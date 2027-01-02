-- Stocke les favoris et le statut de visionnage des médias.
-- Les informations sont conservées indépendamment des métadonnées
-- et supprimées automatiquement lorsque le média associé est supprimé.

CREATE TABLE media_state (
    media_id INTEGER PRIMARY KEY,

    favorite INTEGER NOT NULL DEFAULT 0
        CHECK (favorite IN (0, 1)),

    watched INTEGER NOT NULL DEFAULT 0
        CHECK (watched IN (0, 1)),

    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,

    FOREIGN KEY (media_id)
        REFERENCES media_items(id) ON DELETE CASCADE
);