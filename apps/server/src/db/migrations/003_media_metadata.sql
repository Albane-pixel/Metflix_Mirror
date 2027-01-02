-- Stores metadata retrieved from external providers.
-- Stores locally cached artwork for offline access.
-- Removes associated metadata and artwork when a media item is deleted.

CREATE TABLE media_metadata (
    media_id INTEGER PRIMARY KEY,

    provider TEXT NOT NULL
        CHECK (provider IN ('tmdb', 'musicbrainz')),

    external_id TEXT NOT NULL,

    language TEXT,

    metadata_json TEXT NOT NULL
        CHECK (
            json_valid(metadata_json)
            AND json_type(metadata_json) = 'object'
        ),

    fetched_at_ms INTEGER NOT NULL
        CHECK (fetched_at_ms >= 0),

    FOREIGN KEY (media_id)
        REFERENCES media_items(id) ON DELETE CASCADE
);

CREATE TABLE media_artwork (
    media_id INTEGER NOT NULL,

    kind TEXT NOT NULL
        CHECK (kind IN ('poster', 'backdrop')),

    source_url TEXT NOT NULL,

    mime_type TEXT NOT NULL
        CHECK (
            mime_type IN (
                'image/jpeg',
                'image/png',
                'image/webp'
            )
        ),

    image_data BLOB NOT NULL
        CHECK (length(image_data) BETWEEN 1 AND 8388608),

    fetched_at_ms INTEGER NOT NULL
        CHECK (fetched_at_ms >= 0),

    PRIMARY KEY (media_id, kind),

    FOREIGN KEY (media_id)
        REFERENCES media_metadata(media_id) ON DELETE CASCADE
);

CREATE INDEX idx_media_metadata_provider_external
    ON media_metadata(provider, external_id);