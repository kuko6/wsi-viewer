import {
  BrowserWindow,
  dialog,
  ipcMain,
  type IpcMainInvokeEvent,
} from 'electron'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import {
  copyFile,
  open,
  unlink,
  type FileHandle,
} from 'node:fs/promises'

const MAX_EXPORT_CHUNK_BYTES = 2 * 1024 * 1024
const FEATURE_COLLECTION_HEADER = '{"type":"FeatureCollection","features":['
const FEATURE_COLLECTION_FOOTER = ']}'

type AnnotationExportSession = {
  id: string
  senderId: number
  destinationPath: string
  temporaryPath: string
  file: FileHandle
}

const sessions = new Map<string, AnnotationExportSession>()
const watchedSenderIds = new Set<number>()

function ownedSession(event: IpcMainInvokeEvent, id: unknown) {
  if (typeof id !== 'string') {
    throw new Error('Invalid annotation export id')
  }
  const session = sessions.get(id)
  if (!session || session.senderId !== event.sender.id) {
    throw new Error('Annotation export session is unavailable')
  }
  return session
}

async function closeAndRemoveTemporary(
  session: AnnotationExportSession,
): Promise<void> {
  sessions.delete(session.id)
  await session.file.close().catch(() => undefined)
  await unlink(session.temporaryPath).catch(() => undefined)
}

async function abortSenderExports(senderId: number): Promise<void> {
  const owned = [...sessions.values()].filter(
    (session) => session.senderId === senderId,
  )
  await Promise.all(owned.map(closeAndRemoveTemporary))
}

function watchExportOwner(event: IpcMainInvokeEvent) {
  if (event.sender.isDestroyed()) {
    void abortSenderExports(event.sender.id)
    return
  }
  if (watchedSenderIds.has(event.sender.id)) return
  watchedSenderIds.add(event.sender.id)
  event.sender.once('destroyed', () => {
    watchedSenderIds.delete(event.sender.id)
    void abortSenderExports(event.sender.id)
  })
}

export function registerAnnotationExportIpc() {
  ipcMain.removeHandler('annotations:stream-start')
  ipcMain.removeHandler('annotations:stream-append')
  ipcMain.removeHandler('annotations:stream-finish')
  ipcMain.removeHandler('annotations:stream-abort')

  ipcMain.handle(
    'annotations:stream-start',
    async (event, payload: unknown) => {
      if (typeof payload !== 'object' || payload === null) {
        throw new Error('Invalid annotation export request')
      }
      const defaultPath = (payload as { defaultPath?: unknown }).defaultPath
      if (typeof defaultPath !== 'string' || defaultPath.length > 4096) {
        throw new Error('Invalid annotation export filename')
      }
      const owner = BrowserWindow.fromWebContents(event.sender)
      if (!owner) return null
      const result = await dialog.showSaveDialog(owner, {
        defaultPath,
        filters: [{ name: 'GeoJSON', extensions: ['geojson', 'json'] }],
      })
      if (result.canceled || !result.filePath) return null

      const id = randomUUID()
      const temporaryPath = path.join(
        path.dirname(result.filePath),
        `.${path.basename(result.filePath)}.${id}.tmp`,
      )
      const file = await open(temporaryPath, 'wx')
      const session: AnnotationExportSession = {
        id,
        senderId: event.sender.id,
        destinationPath: result.filePath,
        temporaryPath,
        file,
      }
      try {
        await file.write(FEATURE_COLLECTION_HEADER)
        sessions.set(id, session)
        watchExportOwner(event)
        return id
      } catch (error) {
        await closeAndRemoveTemporary(session)
        throw error
      }
    },
  )

  ipcMain.handle(
    'annotations:stream-append',
    async (event, id: unknown, chunk: unknown) => {
      const session = ownedSession(event, id)
      if (
        typeof chunk !== 'string' ||
        Buffer.byteLength(chunk, 'utf8') > MAX_EXPORT_CHUNK_BYTES
      ) {
        throw new Error('Invalid annotation export chunk')
      }
      await session.file.write(chunk)
    },
  )

  ipcMain.handle(
    'annotations:stream-finish',
    async (event, id: unknown) => {
      const session = ownedSession(event, id)
      sessions.delete(session.id)
      try {
        await session.file.write(FEATURE_COLLECTION_FOOTER)
        await session.file.sync()
        await session.file.close()
        await copyFile(session.temporaryPath, session.destinationPath)
        await unlink(session.temporaryPath)
        return true
      } catch (error) {
        await session.file.close().catch(() => undefined)
        await unlink(session.temporaryPath).catch(() => undefined)
        throw error
      }
    },
  )

  ipcMain.handle(
    'annotations:stream-abort',
    async (event, id: unknown) => {
      const session = ownedSession(event, id)
      await closeAndRemoveTemporary(session)
    },
  )
}

export function disposeAnnotationExports() {
  watchedSenderIds.clear()
  for (const session of [...sessions.values()]) {
    void closeAndRemoveTemporary(session)
  }
}
