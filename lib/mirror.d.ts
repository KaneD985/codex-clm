/**
 * Disk mirror & overlay persistence helpers for `codex-clm`.
 */
import type { OverlayRule } from './overlay-engine.js';
export interface MirrorLocation {
    readonly directory: string;
    readonly absolutePath: string;
    readonly displayPath: string;
    readonly fileName: string;
    readonly overlayPath: string;
}
export declare function sanitizeSessionId(sessionId: string): string;
export declare function resolveMirrorLocation(workspaceDir: string, mirrorDir: string, sessionId: string): MirrorLocation;
export declare function ensureMirrorDirectory(directory: string): void;
export declare function writeMirrorFile(location: MirrorLocation, content: string): void;
export declare function readMirrorFile(location: MirrorLocation): {
    readonly text: string;
    readonly sha256: string;
} | null;
export declare function loadPersistedOverlays(location: MirrorLocation): OverlayRule[];
export declare function savePersistedOverlays(location: MirrorLocation, overlays: readonly OverlayRule[]): void;
export declare function cleanupMirrorFiles(location: MirrorLocation, removeOverlay?: boolean): void;
//# sourceMappingURL=mirror.d.ts.map