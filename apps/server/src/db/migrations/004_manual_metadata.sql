-- Stores manually selected external media identifiers.
-- Stores user corrections independently of the automatic metadata cache.

CREATE TABLE media_metadata_selections (
    media_id INTEGER PRIMARY KEY,

    provider TEXT NOT NULL
        CHECK (provider IN ('tmdb', 'musicbrainz')),

    external_id TEXT NOT NULL,

    updated_at_ms INTEGER NOT NULL,

    FOREIGN KEY (media_id)
        REFERENCES media_items(id) ON DELETE CASCADE
);

CREATE TABLE media_metadata_overrides (
    media_id INTEGER PRIMARY KEY,

    overrides_json TEXT NOT NULL
        CHECK (
            json_valid(overrides_json)
            AND json_type(overrides_json) = 'object'
        ),

    updated_at_ms INTEGER NOT NULL,

    FOREIGN KEY (media_id)
        REFERENCES media_items(id) ON DELETE CASCADE
);