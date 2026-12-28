/**
 * Définit les erreurs spécifiques aux opérations de scan
 * des sources multimédias.
 * Permet de distinguer les différentes causes d'échec
 * et de transmettre des messages d'erreur adaptés.
 */

export type ScanErrorCode =
    | "SOURCE_NOT_FOUND"
    | "SCAN_IN_PROGRESS"
    | "SCAN_INCOMPLETE"
    | "EMPTY_SOURCE_CONFIRMATION_REQUIRED"
    | "SCAN_PERSISTENCE_FAILED";

export class ScanError extends Error {
    public readonly code: ScanErrorCode;

    constructor(code: ScanErrorCode, message: string) {
        super(message);

        this.name = "ScanError";
        this.code = code;
    }
}