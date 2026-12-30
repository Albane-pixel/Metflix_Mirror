/**
 * Génère un fichier WAV silencieux avec des métadonnées fictives
 * afin de tester la reconnaissance musicale sans fichiers externes.
 */

export interface TestAudioTags {
    title?: string;
    artist?: string;
    album?: string;
    trackNumber?: number;
    year?: number;
}

function createChunk(id: string, data: Buffer): Buffer {
    const header = Buffer.alloc(8);

    header.write(id, 0, 4, "ascii");
    header.writeUInt32LE(data.length, 4);

    return Buffer.concat([
        header,
        data,
        Buffer.alloc(data.length % 2)
    ]);
}

function infoTag(id: string, value: string): Buffer {
    return createChunk(
        id,
        Buffer.from(value + "\0", "utf8")
    );
}

export function createTaggedWave(
    tags: TestAudioTags
): Buffer {
    const format = Buffer.alloc(16);

    format.writeUInt16LE(1, 0);
    format.writeUInt16LE(1, 2);
    format.writeUInt32LE(8000, 4);
    format.writeUInt32LE(16000, 8);
    format.writeUInt16LE(2, 12);
    format.writeUInt16LE(16, 14);

    const metadata: Buffer[] = [];

    if (tags.title) {
        metadata.push(infoTag("INAM", tags.title));
    }

    if (tags.artist) {
        metadata.push(infoTag("IART", tags.artist));
    }

    if (tags.album) {
        metadata.push(infoTag("IPRD", tags.album));
    }

    if (tags.trackNumber !== undefined) {
        metadata.push(
            infoTag("ITRK", String(tags.trackNumber))
        );
    }

    if (tags.year !== undefined) {
        metadata.push(infoTag("YEAR", String(tags.year)));
        metadata.push(infoTag("ICRD", String(tags.year)));
    }

    const chunks: Buffer[] = [
        Buffer.from("WAVE"),
        createChunk("fmt ", format)
    ];

    if (metadata.length > 0) {
        chunks.push(
            createChunk(
                "LIST",
                Buffer.concat([
                    Buffer.from("INFO"),
                    ...metadata
                ])
            )
        );
    }

    chunks.push(
        createChunk("data", Buffer.alloc(1600))
    );

    return createChunk(
        "RIFF",
        Buffer.concat(chunks)
    );
}