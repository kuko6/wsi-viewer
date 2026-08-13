import {
  disposeImageSession,
  type ImageSession,
} from './imageSession'

type SessionEntry = {
  session: ImageSession
  owners: Set<string>
}

// A session owns the loader array and its local-file capability. Mirrored
// panes will share that exact session, so loader disposal belongs here rather
// than in an individual pane component.
export class ImageSessionRegistry {
  private readonly entries = new Map<string, SessionEntry>()
  private readonly sessionByOwner = new Map<string, string>()

  acquire(session: ImageSession, ownerId: string) {
    const ownedSessionId = this.sessionByOwner.get(ownerId)
    if (ownedSessionId && ownedSessionId !== session.id) {
      throw new Error('Pane must release its current image before replacement')
    }

    const existing = this.entries.get(session.id)
    if (existing && existing.session !== session) {
      throw new Error('Image session id was reused for another loader')
    }

    const entry = existing ?? { session, owners: new Set<string>() }
    entry.owners.add(ownerId)
    this.entries.set(session.id, entry)
    this.sessionByOwner.set(ownerId, session.id)
  }

  release(session: ImageSession, ownerId: string) {
    if (this.sessionByOwner.get(ownerId) !== session.id) return
    this.sessionByOwner.delete(ownerId)

    const entry = this.entries.get(session.id)
    if (!entry || entry.session !== session) return
    entry.owners.delete(ownerId)
    if (entry.owners.size > 0) return

    // Delete before disposal so an idempotent/re-entrant release cannot see a
    // half-retired entry.
    this.entries.delete(session.id)
    disposeImageSession(session)
  }

  disposeUnowned(session: ImageSession) {
    if (this.entries.has(session.id)) {
      throw new Error('Cannot discard an image session that still has owners')
    }
    disposeImageSession(session)
  }

  disposeAll() {
    const sessions = Array.from(
      this.entries.values(),
      (entry) => entry.session,
    )
    this.entries.clear()
    this.sessionByOwner.clear()
    for (const session of sessions) disposeImageSession(session)
  }
}
