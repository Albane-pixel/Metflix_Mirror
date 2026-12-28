-- Defines the secure storage of SMB source credentials.
-- Stores the authentication mode and encrypted credentials
-- without storing usernames or passwords in plaintext.

CREATE TABLE source_credentials (
    source_id INTEGER PRIMARY KEY,

    mode TEXT NOT NULL
        CHECK (mode IN ('authenticated', 'guest')),

    ciphertext BLOB,
    iv BLOB,
    auth_tag BLOB,

    FOREIGN KEY (source_id)
        REFERENCES sources(id) ON DELETE CASCADE,

    CHECK (
        (
            mode = 'guest'
            AND ciphertext IS NULL
            AND iv IS NULL
            AND auth_tag IS NULL
        )
        OR
        (
            mode = 'authenticated'
            AND ciphertext IS NOT NULL
            AND length(ciphertext) > 0
            AND iv IS NOT NULL
            AND length(iv) = 12
            AND auth_tag IS NOT NULL
            AND length(auth_tag) = 16
        )
    )
);