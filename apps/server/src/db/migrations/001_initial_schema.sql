-- Migration initiale de la base de données Metflix.
-- Définit les tables, les relations, les contraintes d'intégrité
-- et les index nécessaires à la gestion des sources multimédias,
-- des médias, des fichiers, des appareils et des sessions.


-- Media sources
CREATE TABLE sources (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('local', 'smb')),
    location TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'unknown'
        CHECK (status IN ('unknown', 'available', 'unavailable')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,

    UNIQUE (type, location)
);

-- Recognized media
CREATE TABLE media_items (
    id INTEGER PRIMARY KEY,
    type TEXT NOT NULL CHECK (
        type IN ('movie', 'series', 'season', 'episode', 'album', 'track')
    ),
    title TEXT NOT NULL,
    release_year INTEGER,
    artist TEXT,
    parent_id INTEGER,
    sequence_number INTEGER CHECK (sequence_number >= 0),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,

    FOREIGN KEY (parent_id)
        REFERENCES media_items(id) ON DELETE SET NULL
);

-- Scanned media files
CREATE TABLE media_files (
    id INTEGER PRIMARY KEY,
    source_id INTEGER NOT NULL,
    media_id INTEGER,
    relative_path TEXT NOT NULL,
    size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
    modified_at_ms INTEGER NOT NULL,
    last_seen_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,

    FOREIGN KEY (source_id)
        REFERENCES sources(id) ON DELETE CASCADE,

    FOREIGN KEY (media_id)
        REFERENCES media_items(id) ON DELETE SET NULL,

    UNIQUE (source_id, relative_path)
);

-- Registered devices
CREATE TABLE devices (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('desktop', 'remote')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_seen_at TEXT
);

-- Device sessions
CREATE TABLE sessions (
    id TEXT PRIMARY KEY NOT NULL,
    device_id TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at TEXT NOT NULL,
    revoked_at TEXT,

    FOREIGN KEY (device_id)
        REFERENCES devices(id) ON DELETE CASCADE
);

-- Indexes
CREATE INDEX idx_media_items_parent ON media_items(parent_id);
CREATE INDEX idx_media_items_type ON media_items(type);
CREATE INDEX idx_media_files_media ON media_files(media_id);
CREATE INDEX idx_sessions_device ON sessions(device_id);