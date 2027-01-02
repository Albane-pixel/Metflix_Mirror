-- Stocke la progression de lecture de chaque fichier multimédia.
-- Permet de reprendre la lecture après un redémarrage de l'application.
-- Les informations sont supprimées automatiquement lorsque
-- le fichier multimédia associé est supprimé.

CREATE TABLE playback_progress (
    file_id INTEGER PRIMARY KEY,

    position_seconds REAL NOT NULL DEFAULT 0
        CHECK (position_seconds >= 0),

    duration_seconds REAL
        CHECK (
            duration_seconds IS NULL
            OR (
                duration_seconds > 0
                AND position_seconds <= duration_seconds
            )
        ),

    completed INTEGER NOT NULL DEFAULT 0
        CHECK (completed IN (0, 1)),

    file_size_bytes INTEGER NOT NULL
        CHECK (file_size_bytes >= 0),

    file_modified_at_ms INTEGER NOT NULL,

    updated_at_ms INTEGER NOT NULL,

    FOREIGN KEY (file_id)
        REFERENCES media_files(id) ON DELETE CASCADE
);