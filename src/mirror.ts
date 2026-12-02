/**
 * Disk mirror & overlay persistence helpers for `codex-clm`.
 */

import fs from 'node:fs'
import path from 'node:path'
import type { OverlayRule } from './overlay-engine.js'
import { sha256Hex } from './responses-types.js'

export interface MirrorLocation {
  readonly directory: string
  readonly absolutePath: string
  readonly displayPath: string
  readonly fileName: string
  readonly overlayPath: string
}

export function sanitizeSessionId(sessionId: string): string {
  const cleaned = sessionId.replace(/[^A-Za-z0-9._-]/g, '_')
  return cleaned.length > 0 ? cleaned.slice(0, 64) : 'default'
}

export function resolveMirrorLocation(
  workspaceDir: string,
  mirrorDir: string,
  sessionId: string,
): MirrorLocation {
  const directory = path.isAbsolute(mirrorDir)
    ? mirrorDir
    : path.resolve(workspaceDir, mirrorDir)
  const stem = sanitizeSessionId(sessionId)
  const fileName = `LIVE_CTX_${stem}.txt`
  const absolutePath = path.join(directory, fileName)
  const overlayPath = path.join(directory, `.overlay_${stem}.json`)
  const rel = path.relative(workspaceDir, absolutePath)
  const displayPath = rel.length > 0 && !rel.startsWith('..') && !path.isAbsolute(rel)
    ? rel.split(path.sep).join('/')
    : absolutePath

  return {
    directory,
    absolutePath,
    displayPath,
    fileName,
    overlayPath,
  }
}

export function ensureMirrorDirectory(directory: string): void {
  fs.mkdirSync(directory, { recursive: true })
  const gitignorePath = path.join(directory, '.gitignore')
  if (!fs.existsSync(gitignorePath)) {
    try {
      fs.writeFileSync(gitignorePath, '*\n', { encoding: 'utf8', flag: 'wx' })
    } catch {
      // Ignore race or read-only errors.
    }
  }
}

export function writeMirrorFile(location: MirrorLocation, content: string): void {
  ensureMirrorDirectory(location.directory)
  const tmpPath = `${location.absolutePath}.tmp.${process.pid}.${Date.now()}`
  fs.writeFileSync(tmpPath, content, 'utf8')
  fs.renameSync(tmpPath, location.absolutePath)
}

export function readMirrorFile(location: MirrorLocation): { readonly text: string; readonly sha256: string } | null {
  try {
    const text = fs.readFileSync(location.absolutePath, 'utf8')
    return { text, sha256: sha256Hex(text.replace(/\r\n/g, '\n')) }
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null
    throw error
  }
}

export function loadPersistedOverlays(location: MirrorLocation): OverlayRule[] {
  try {
    const raw = fs.readFileSync(location.overlayPath, 'utf8')
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? (parsed as OverlayRule[]) : []
  } catch {
    return []
  }
}

export function savePersistedOverlays(location: MirrorLocation, overlays: readonly OverlayRule[]): void {
  ensureMirrorDirectory(location.directory)
  const tmpPath = `${location.overlayPath}.tmp.${process.pid}.${Date.now()}`
  fs.writeFileSync(tmpPath, JSON.stringify(overlays, null, 2), 'utf8')
  fs.renameSync(tmpPath, location.overlayPath)
}

export function cleanupMirrorFiles(location: MirrorLocation, removeOverlay = false): void {
  try {
    fs.unlinkSync(location.absolutePath)
  } catch {
    // Already removed.
  }
  if (removeOverlay) {
    try {
      fs.unlinkSync(location.overlayPath)
    } catch {
      // Already removed.
    }
  }
}
