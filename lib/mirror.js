/**
 * Disk mirror & overlay persistence helpers for `codex-clm`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { sha256Hex } from './responses-types.js';
export function sanitizeSessionId(sessionId) {
    const cleaned = sessionId.replace(/[^A-Za-z0-9._-]/g, '_');
    return cleaned.length > 0 ? cleaned.slice(0, 64) : 'default';
}
export function resolveMirrorLocation(workspaceDir, mirrorDir, sessionId) {
    const directory = path.isAbsolute(mirrorDir)
        ? mirrorDir
        : path.resolve(workspaceDir, mirrorDir);
    const stem = sanitizeSessionId(sessionId);
    const fileName = `LIVE_CTX_${stem}.txt`;
    const absolutePath = path.join(directory, fileName);
    const overlayPath = path.join(directory, `.overlay_${stem}.json`);
    const rel = path.relative(workspaceDir, absolutePath);
    const displayPath = rel.length > 0 && !rel.startsWith('..') && !path.isAbsolute(rel)
        ? rel.split(path.sep).join('/')
        : absolutePath;
    return {
        directory,
        absolutePath,
        displayPath,
        fileName,
        overlayPath,
    };
}
export function ensureMirrorDirectory(directory) {
    fs.mkdirSync(directory, { recursive: true });
    const gitignorePath = path.join(directory, '.gitignore');
    if (!fs.existsSync(gitignorePath)) {
        try {
            fs.writeFileSync(gitignorePath, '*\n', { encoding: 'utf8', flag: 'wx' });
        }
        catch {
            // Ignore race or read-only errors.
        }
    }
}
export function writeMirrorFile(location, content) {
    ensureMirrorDirectory(location.directory);
    const tmpPath = `${location.absolutePath}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmpPath, content, 'utf8');
    fs.renameSync(tmpPath, location.absolutePath);
}
export function readMirrorFile(location) {
    try {
        const text = fs.readFileSync(location.absolutePath, 'utf8');
        return { text, sha256: sha256Hex(text.replace(/\r\n/g, '\n')) };
    }
    catch (error) {
        if (error?.code === 'ENOENT')
            return null;
        throw error;
    }
}
export function loadPersistedOverlays(location) {
    try {
        const raw = fs.readFileSync(location.overlayPath, 'utf8');
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
    }
    catch {
        return [];
    }
}
export function savePersistedOverlays(location, overlays) {
    ensureMirrorDirectory(location.directory);
    const tmpPath = `${location.overlayPath}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmpPath, JSON.stringify(overlays, null, 2), 'utf8');
    fs.renameSync(tmpPath, location.overlayPath);
}
export function cleanupMirrorFiles(location, removeOverlay = false) {
    try {
        fs.unlinkSync(location.absolutePath);
    }
    catch {
        // Already removed.
    }
    if (removeOverlay) {
        try {
            fs.unlinkSync(location.overlayPath);
        }
        catch {
            // Already removed.
        }
    }
}
//# sourceMappingURL=mirror.js.map