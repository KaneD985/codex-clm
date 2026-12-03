/**
 * Disk mirror & overlay persistence helpers for `codex-clm`.
 */

import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { OverlayRule } from './overlay-engine.js'
import { sha256Hex } from './responses-types.js'

const MAX_MIRROR_BYTES = 16 * 1024 * 1024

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

function atomicWritePrivateFile(targetPath: string, content: string): void {
  const tmpPath = `${targetPath}.tmp.${randomUUID()}`
  fs.writeFileSync(tmpPath, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
  try {
    fs.renameSync(tmpPath, targetPath)
  } finally {
    fs.rmSync(tmpPath, { force: true })
  }
}

function readRegularUtf8FileBounded(targetPath: string, maxBytes: number): string | null {
  let fd: number | undefined
  try {
    const stat = fs.lstatSync(targetPath)
    if (!stat.isFile() || stat.size > maxBytes) return null
    const flags = fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | (fs.constants.O_NOFOLLOW ?? 0)
    fd = fs.openSync(targetPath, flags)
    const opened = fs.fstatSync(fd)
    if (!opened.isFile() || opened.size > maxBytes) return null
    const buf = Buffer.allocUnsafe(opened.size)
    let offset = 0
    while (offset < opened.size) {
      const read = fs.readSync(fd, buf, offset, opened.size - offset, offset)
      if (read === 0) break
      offset += read
    }
    return buf.subarray(0, offset).toString('utf8')
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException)?.code
    if (code === 'ENOENT' || code === 'ELOOP') return null
    throw error
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}

export function writeMirrorFile(location: MirrorLocation, content: string): void {
  ensureMirrorDirectory(location.directory)
  atomicWritePrivateFile(location.absolutePath, content)
}

export function readMirrorFile(location: MirrorLocation): { readonly text: string; readonly sha256: string } | null {
  const text = readRegularUtf8FileBounded(location.absolutePath, MAX_MIRROR_BYTES)
  if (text === null) return null
  return { text, sha256: sha256Hex(text.replace(/\r\n/g, '\n')) }
}

export function loadPersistedOverlays(location: MirrorLocation): OverlayRule[] {
  try {
    const raw = readRegularUtf8FileBounded(location.overlayPath, MAX_MIRROR_BYTES)
    if (raw === null) return []
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? (parsed as OverlayRule[]) : []
  } catch {
    return []
  }
}

export function savePersistedOverlays(location: MirrorLocation, overlays: readonly OverlayRule[]): void {
  ensureMirrorDirectory(location.directory)
  atomicWritePrivateFile(location.overlayPath, JSON.stringify(overlays, null, 2))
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
