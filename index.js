/**
 * dsh-session-trash — Host half.
 *
 * DSH has archive but no delete verb and its session persistence seam has no
 * deletion API. This plugin therefore owns a small, local Trash beside the
 * session store:
 *
 *   <DSH_HOME>/data/dsh-session-trash/<entry-id>/
 *     meta.json          restore data (title, original folders, flags, sizes)
 *     data/<folder>/     the moved session-owned directory
 *
 * A Session leaves the sidebar only after its live writer is stopped and
 * closed. Its directory is renamed into Trash, not erased, so Restore returns
 * byte-identical history to its original location. Permanent deletion removes
 * only the Trash entry. Attachments and project files are never touched.
 *
 * The Web Client talks to this Host half through owner-only, authenticated
 * same-origin routes. No Client-side dependency on generated Remote
 * descriptors is needed, which keeps the bundle build-free.
 */
import { randomUUID } from 'node:crypto'
import { promises as fsp } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

/** The browser carrier is the only mandatory Host service. */
export const inject = ['webServer']

/** Browser-facing route prefix. Kept outside `/api` and unique to this plugin. */
export const ROUTE_PREFIX = '/__dsh-session-trash'

const META_FILE = 'meta.json'
const DATA_DIR = 'data'
const META_VERSION = 1
const MAX_BODY_BYTES = 16 * 1024
const MAX_TITLE_CHARS = 300
const SESSION_IDLE_TIMEOUT_MS = 30_000

/** A refusal with a stable code, an HTTP status, and optional response details. */
export class TrashError extends Error {
  /**
   * @param {string} code machine-readable failure code.
   * @param {string} message user-safe explanation.
   * @param {number} status HTTP status for route responses.
   * @param {object} [details] extra fields copied onto the JSON error body.
   */
  constructor(code, message, status = 500, details = {}) {
    super(message)
    this.name = 'TrashError'
    this.code = code
    this.status = status
    this.details = details
  }
}

// ---------------------------------------------------------------------------
// Small shared helpers
// ---------------------------------------------------------------------------

/** @param {unknown} value @returns {string} */
function messageOf(value) {
  return value instanceof Error ? value.message : String(value)
}

/** @param {object} ctx @param {string} name */
function serviceOf(ctx, name) {
  return typeof ctx.get === 'function' ? ctx.get(name) : ctx[name]
}

/** The Harness data root. */
function dshHome() {
  const configured = typeof process.env.DSH_HOME === 'string' ? process.env.DSH_HOME.trim() : ''
  return configured === '' ? join(homedir(), '.dsh') : resolve(configured)
}

/**
 * One strict descendant check.
 * @param {string} root containing directory.
 * @param {string} target candidate path.
 */
function isInside(root, target) {
  const base = resolve(root)
  const candidate = resolve(target)
  if (candidate === base) return false
  const rel = relative(base, candidate)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

/** Whether a string can name one direct child without escaping its parent. */
function isSafeSegment(value) {
  return typeof value === 'string'
    && value.length > 0
    && value.length <= 255
    && value !== '.'
    && value !== '..'
    && value.includes('\0') === false
    && value.includes('/') === false
    && value.includes('\\') === false
}

/** Normalize one display title or return an empty string. */
function cleanTitle(value) {
  if (typeof value !== 'string') return ''
  return value.replace(/[\u0000-\u001f\u007f]+/gu, ' ').trim().slice(0, MAX_TITLE_CHARS)
}

/** Validate a Session ID supplied by a request. IDs are opaque and never used as paths. */
function requireSessionId(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 512 || value.includes('\0')) {
    throw new TrashError('invalid-request', 'A valid sessionId is required.', 400)
  }
  return value
}

/** Validate a Trash entry ID supplied by a request. Our own IDs are UUIDs. */
function requireEntryId(value) {
  if (typeof value !== 'string' || !isSafeSegment(value) || value.startsWith('.')) {
    throw new TrashError('invalid-request', 'A valid Trash entry id is required.', 400)
  }
  return value
}

/** Whether a filesystem path exists. */
async function pathExists(target) {
  try {
    await fsp.lstat(target)
    return true
  } catch (error) {
    if (error?.code === 'ENOENT') return false
    throw error
  }
}

/** Byte size of the regular files below one directory; symlinks are not followed. */
async function directorySize(directory) {
  let total = 0
  const walk = async (current) => {
    for (const entry of await fsp.readdir(current, { withFileTypes: true })) {
      const child = join(current, entry.name)
      if (entry.isDirectory()) {
        await walk(child)
      } else if (entry.isFile()) {
        try {
          total += (await fsp.lstat(child)).size
        } catch (error) {
          if (error?.code !== 'ENOENT') throw error
        }
      }
    }
  }
  try {
    await walk(directory)
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  return total
}

/** Move one directory, falling back to copy-and-remove across filesystems. */
async function moveDirectory(from, to) {
  await fsp.mkdir(dirname(to), { recursive: true })
  try {
    await fsp.rename(from, to)
    return
  } catch (error) {
    if (error?.code !== 'EXDEV') throw error
  }
  await fsp.cp(from, to, { recursive: true, force: false, errorOnExist: true, dereference: false })
  await fsp.rm(from, { recursive: true, force: true })
}

/** Resolve after the promise settles or reject with a stable timeout error. */
async function withTimeout(promise, ms, code) {
  let timer
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(new TrashError(code, 'The session is still stopping. Try again in a moment.', 409))
        }, ms)
        // Do not hold the process open for a timeout guard.
        timer.unref?.()
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

/** The directory this plugin owns for Trash entries. */
function trashDirectory() {
  // Durable, user-owned records belong in the home's `data` category. A
  // Trash entry is the only remaining copy of a deleted Session's history.
  return join(dshHome(), 'data', 'dsh-session-trash')
}

/** Ensure the Trash root exists and is a real directory, returning its path. */
async function openTrash(create) {
  const root = trashDirectory()
  if (create) {
    await fsp.mkdir(root, { recursive: true, mode: 0o700 })
    const info = await fsp.lstat(root)
    if (!info.isDirectory() || info.isSymbolicLink()) {
      throw new TrashError('storage-error', 'The Trash location is not a usable directory.', 500)
    }
    return root
  }
  try {
    const info = await fsp.lstat(root)
    if (!info.isDirectory() || info.isSymbolicLink()) {
      throw new TrashError('storage-error', 'The Trash location is not a usable directory.', 500)
    }
    return root
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
}

// ---------------------------------------------------------------------------
// Trash index (meta.json inside every entry)
// ---------------------------------------------------------------------------

/** Validate a restore record read from disk. */
function validMeta(meta, entryId) {
  if (meta === null || typeof meta !== 'object' || Array.isArray(meta)) return false
  if (meta.version !== META_VERSION || meta.id !== entryId) return false
  if (!Number.isFinite(meta.deletedAt) || typeof meta.title !== 'string') return false
  if (typeof meta.rootSessionId !== 'string' || meta.rootSessionId === '') return false
  if (typeof meta.cwd !== 'string' || meta.cwd.includes('\0')) return false
  if (typeof meta.archived !== 'boolean' || typeof meta.pinned !== 'boolean') return false
  if (!Array.isArray(meta.sessions) || meta.sessions.length === 0) return false
  const seen = new Set()
  for (const session of meta.sessions) {
    if (session === null || typeof session !== 'object') return false
    if (typeof session.sessionId !== 'string' || session.sessionId === '' || seen.has(session.sessionId)) return false
    seen.add(session.sessionId)
    if (typeof session.relativeDir !== 'string' || session.relativeDir === '' || isAbsolute(session.relativeDir)) return false
    const parts = session.relativeDir.split(/[\\/]+/u)
    if (parts.length === 0 || parts.some(part => part === '' || part === '.' || part === '..')) return false
    if (!isSafeSegment(session.dataDir)) return false
    if (!Array.isArray(session.workspaceIds) || session.workspaceIds.some(value => typeof value !== 'string')) return false
    if (!Array.isArray(session.workspacePaths) || session.workspacePaths.some(value => typeof value !== 'string')) return false
    if (typeof session.archived !== 'boolean' || typeof session.pinned !== 'boolean') return false
    if (typeof session.cwd !== 'string' || session.cwd.includes('\0')) return false
    if (typeof session.origin !== 'string' || session.origin.includes('\0')) return false
    if (!Number.isFinite(session.sizeBytes) || session.sizeBytes < 0) return false
  }
  return true
}

/** Read and validate one entry's meta.json. */
async function readMeta(entryDir, entryId) {
  let parsed
  try {
    parsed = JSON.parse(await fsp.readFile(join(entryDir, META_FILE), 'utf8'))
  } catch (error) {
    if (error?.code === 'ENOENT' || error instanceof SyntaxError) return null
    throw error
  }
  return validMeta(parsed, entryId) ? parsed : null
}

/** Write meta.json atomically inside an entry. */
async function writeMeta(entryDir, meta) {
  const temporary = join(entryDir, `.meta-${randomUUID()}.tmp`)
  await fsp.writeFile(temporary, `${JSON.stringify(meta, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  try {
    await fsp.rename(temporary, join(entryDir, META_FILE))
  } catch (error) {
    await fsp.rm(temporary, { force: true }).catch(() => {})
    throw error
  }
}

/** Valid entries, newest first, together with their metadata. */
async function readEntries(root) {
  if (root === null) return []
  let dirents
  try {
    dirents = await fsp.readdir(root, { withFileTypes: true })
  } catch (error) {
    if (error?.code === 'ENOENT') return []
    throw error
  }
  const entries = []
  for (const dirent of dirents) {
    if (!dirent.isDirectory() || !isSafeSegment(dirent.name) || dirent.name.startsWith('.')) continue
    const entryDir = join(root, dirent.name)
    const meta = await readMeta(entryDir, dirent.name)
    if (meta === null) continue
    entries.push({ id: dirent.name, dir: entryDir, meta })
  }
  entries.sort((left, right) => right.meta.deletedAt - left.meta.deletedAt)
  return entries
}

/** Index unsupported or missing session stores as a single refusal shape. */
function unsupportedBackend() {
  return new TrashError(
    'unsupported-backend',
    'Deleting and restoring sessions needs the local JSONL session store.',
    501,
  )
}

// ---------------------------------------------------------------------------
// Trash service (operations shared by all routes)
// ---------------------------------------------------------------------------

/**
 * The plugin's one stateful service. Operations serialize on an in-process
 * chain so two browser tabs cannot move the same Session at the same time.
 */
export class SessionTrash {
  /** @param {object} ctx Host Cordis context. */
  constructor(ctx) {
    this.ctx = ctx
    this.chain = Promise.resolve()
    this.log = (level, text) => {
      const logger = ctx.logger?.[level] ?? ctx.logger?.[level === 'warn' ? 'warn' : 'info']
      if (typeof logger === 'function') logger.call(ctx.logger, `[session-trash] ${text}`)
    }
  }

  /** Run one mutating operation alone. */
  enqueue(operation) {
    const next = this.chain.then(operation, operation)
    this.chain = next.then(() => undefined, () => undefined)
    return next
  }

  /** Resolve the active session store and its JSONL root. */
  async storeContext() {
    const persistence = serviceOf(this.ctx, 'sessionPersistence')
    if (persistence === undefined || typeof persistence.stat !== 'function' || typeof persistence.list !== 'function') {
      throw unsupportedBackend()
    }
    let root
    const instanceRoot = persistence.config?.root
    let jsonlBackend = persistence.constructor?.name === 'JsonlSessionPersistence'
    if (typeof instanceRoot === 'string' && isAbsolute(instanceRoot)) {
      root = resolve(instanceRoot)
      jsonlBackend = true
    }
    if (root === undefined || !jsonlBackend) {
      try {
        for (const snapshot of await persistence.list()) {
          if (snapshot?.location?.kind !== 'jsonl') continue
          const file = snapshot.location.path
          if (typeof file === 'string' && isAbsolute(file)) {
            root = dirname(dirname(dirname(file)))
            jsonlBackend = true
            break
          }
        }
      } catch {
        // An unavailable listing cannot establish a supported root.
      }
    }
    if (root === undefined || !jsonlBackend) throw unsupportedBackend()
    return {
      persistence,
      sessionsRoot: root,
      registry: serviceOf(this.ctx, 'workspaceRegistry'),
    }
  }

  /** Public state for the Settings page and the sidebar refresh path. */
  async list() {
    const root = await openTrash(false)
    const entries = await readEntries(root)
    const items = entries.map(({ id, meta }) => ({
      id,
      title: meta.title,
      deletedAt: meta.deletedAt,
      sizeBytes: meta.sessions.reduce((sum, session) => sum + session.sizeBytes, 0),
      cwd: meta.cwd,
      sessionCount: meta.sessions.length,
      archived: meta.archived,
      pinned: meta.pinned,
    }))
    const totalBytes = items.reduce((sum, item) => sum + item.sizeBytes, 0)
    return { items, totalBytes }
  }

  /** Move one Session (and its hidden descendants) into Trash. */
  remove(sessionId, options = {}) {
    return this.enqueue(() => this.removeNow(requireSessionId(sessionId), {
      title: cleanTitle(options.title),
      stopActivity: options.stopActivity === true,
    }))
  }

  /**
   * The actual move. No metadata or filesystem state changes before the
   * activity gate and the live-session close have succeeded.
   */
  async removeNow(sessionId, options) {
    const { persistence, sessionsRoot, registry } = await this.storeContext()
    const sessions = serviceOf(this.ctx, 'sessions')
    const agents = serviceOf(this.ctx, 'agents')

    const live = sessions?.get?.(sessionId)
    let snapshot
    try {
      snapshot = await persistence.stat(sessionId)
    } catch (error) {
      throw new TrashError('storage-error', 'The session could not be read. Nothing was moved.', 500)
    }
    if (live === undefined && snapshot === undefined) {
      throw new TrashError('session-not-found', 'This session no longer exists.', 404)
    }
    const rootHeader = snapshot?.header ?? live?.header
    if (rootHeader === undefined) {
      throw new TrashError('storage-error', 'The session has no readable header. Nothing was moved.', 500)
    }

    const headers = await this.collectHeaders(persistence, sessions)
    headers.set(rootHeader.id, rootHeader)
    const orderedSessions = this.hiddenFamily(rootHeader, headers)

    const plans = orderedSessions.map((header) => ({
      header,
      session: sessions?.get?.(header.id),
      agent: agents?.get?.(header.id),
      workspace: this.captureWorkspace(registry, header.id),
      artifact: null,
      removedFromStore: false,
    }))
    const rootPlan = plans[0]

    // Live teardown uses the registries' entry ownership capabilities. If a
    // future DSH keeps a live Session somewhere else, refuse before stopping
    // any work or moving anything rather than orphaning a writer.
    this.assertLiveCapabilities(plans, sessions, agents)

    // Admission follows the same activity seam the official archive action
    // uses, so a confirmed delete can stop exactly the work the user saw.
    const active = await this.activityOf(plans)
    if (active.length > 0 && options.stopActivity !== true) {
      throw new TrashError('session-active', 'This session still has work in progress.', 409, { active })
    }
    if (options.stopActivity === true) {
      for (const plan of plans) {
        try {
          await this.ctx.parallel('workspace/session-stop', { sessionId: plan.header.id })
        } catch (error) {
          this.log('warn', `stop request for ${plan.header.id} failed: ${messageOf(error)}`)
        }
      }
    }

    const warnings = []
    let liveStopped = false
    const stoppedError = () => new TrashError(
      'delete-after-stop',
      'The delete did not finish, and live session state may have changed. Refresh to see what remains.',
      500,
    )
    for (const plan of plans) {
      const hadLiveSession = plan.session !== undefined || plan.agent !== undefined
      try {
        plan.removedFromStore = await this.closeLiveSession(plan, sessions, warnings)
        if (hadLiveSession) liveStopped = true
      } catch (error) {
        // Reaching here after an Agent/session was in hand means work may
        // already have been stopped (cancel/wait precedes the failure).
        if (hadLiveSession || liveStopped) {
          this.log('warn', `delete for ${plan.header.id} stopped after teardown: ${messageOf(error)}`)
          throw stoppedError()
        }
        if (error instanceof TrashError) throw error
        throw new TrashError('delete-failed', 'The session could not be closed. Nothing was moved.', 500)
      }
    }
    const failAfterStop = (code, message, status = 500) => {
      if (liveStopped) throw stoppedError()
      throw new TrashError(code, message, status)
    }

    // The closed write handle is gone; now the current physical directory is
    // authoritative and can be moved without losing buffered events.
    const artifacts = []
    for (const plan of plans) {
      let next
      try {
        next = await persistence.stat(plan.header.id)
      } catch (error) {
        failAfterStop('storage-error', 'The session could not be re-read after stopping. Nothing was moved.', 500)
      }
      const file = next?.location?.path
      if (typeof file !== 'string' || !isAbsolute(file)) continue
      if (next.location.kind !== 'jsonl') {
        failAfterStop('unsupported-backend', 'The session storage is not JSONL, so it cannot be moved into Trash.', 501)
      }
      const directory = dirname(file)
      if (!isInside(sessionsRoot, directory)) {
        failAfterStop('unsafe-session-path', 'The session directory is outside the session store. Nothing was moved.', 409)
      }
      let info
      try {
        info = await fsp.lstat(directory)
      } catch (error) {
        if (error?.code === 'ENOENT') continue
        failAfterStop('storage-error', 'The session directory could not be inspected. Nothing was moved.', 500)
      }
      if (!info.isDirectory() || info.isSymbolicLink()) {
        failAfterStop('unsafe-session-path', 'The session directory is not a normal directory. Nothing was moved.', 409)
      }
      const dataDir = basename(directory)
      if (!isSafeSegment(dataDir)) {
        failAfterStop('unsafe-session-path', 'The session directory name is not safe to move. Nothing was moved.', 409)
      }
      if (artifacts.some(item => item.dataDir === dataDir)) {
        failAfterStop('unsafe-session-path', 'Two sessions share one storage directory. Nothing was moved.', 409)
      }
      const relativeDir = relative(sessionsRoot, directory)
      if (relativeDir === '' || relativeDir === '..' || relativeDir.startsWith(`..${sep}`) || isAbsolute(relativeDir)) {
        failAfterStop('unsafe-session-path', 'The session directory is outside the session store. Nothing was moved.', 409)
      }
      let sizeBytes
      try {
        sizeBytes = await directorySize(directory)
      } catch (error) {
        this.log('warn', `could not size session directory ${directory}: ${messageOf(error)}`)
        failAfterStop('storage-error', 'The session directory size could not be read. Nothing was moved.', 500)
      }
      const artifact = { plan, directory, relativeDir, dataDir, sizeBytes }
      plan.artifact = artifact
      artifacts.push(artifact)
    }

    if (artifacts.length === 0) {
      // An unmaterialized blank Session has no directory to move. It still
      // leaves live memory and workspace accounting, so it disappears just
      // like a normal delete, but there is nothing that could be restored.
      await this.forgetSessions(plans, warnings)
      this.announceRemoval(plans)
      return { entryId: null, trashed: false, sessionIds: plans.map(plan => plan.header.id), warnings }
    }

    let trashRoot
    let entryId
    let entryDir
    try {
      trashRoot = await openTrash(true)
      entryId = randomUUID()
      entryDir = join(trashRoot, entryId)
      await fsp.mkdir(join(entryDir, DATA_DIR), { recursive: true, mode: 0o700 })
    } catch (error) {
      this.log('warn', `could not prepare Trash entry for ${sessionId}: ${messageOf(error)}`)
      if (liveStopped) throw stoppedError()
      if (error instanceof TrashError) throw error
      throw new TrashError('delete-failed', 'A Trash entry could not be created. The session was kept.', 500)
    }
    const deletedAt = Date.now()
    const meta = {
      version: META_VERSION,
      id: entryId,
      deletedAt,
      title: options.title,
      rootSessionId: rootPlan.header.id,
      cwd: cleanCwd(rootPlan.header.cwd),
      archived: rootPlan.workspace.archived,
      pinned: rootPlan.workspace.pinned,
      sessions: artifacts.map(({ plan, relativeDir, dataDir, sizeBytes }) => ({
        sessionId: plan.header.id,
        title: plan === rootPlan ? options.title : '',
        origin: plan.header.origin ?? '',
        cwd: cleanCwd(plan.header.cwd),
        relativeDir,
        dataDir,
        sizeBytes,
        workspaceIds: plan.workspace.workspaceIds,
        workspacePaths: plan.workspace.workspacePaths,
        archived: plan.workspace.archived,
        pinned: plan.workspace.pinned,
      })),
    }

    const moved = []
    try {
      await writeMeta(entryDir, meta)
      for (const artifact of artifacts) {
        const destination = join(entryDir, DATA_DIR, artifact.dataDir)
        if (await pathExists(destination)) {
          throw new Error(`trash destination already exists: ${artifact.dataDir}`)
        }
        await moveDirectory(artifact.directory, destination)
        moved.push({ from: artifact.directory, to: destination })
      }
    } catch (error) {
      let rollbackFailed = false
      for (const item of moved.reverse()) {
        try {
          await moveDirectory(item.to, item.from)
        } catch (rollbackError) {
          rollbackFailed = true
          this.log('warn', `rollback of ${item.from} failed: ${messageOf(rollbackError)}`)
        }
      }
      if (!rollbackFailed) await fsp.rm(entryDir, { recursive: true, force: true }).catch(() => {})
      if (liveStopped) throw stoppedError()
      throw new TrashError('delete-failed', 'The session files could not be moved into Trash. The session was kept.', 500)
    }

    await this.forgetSessions(plans, warnings)
    for (const artifact of artifacts) {
      try {
        await this.dropProjectionCache(artifact.plan.header.id)
      } catch (error) {
        // Projection checkpoints are derived data; a failed cleanup is
        // diagnostic-only and the next read self-heals it.
        this.log('warn', `projection cache cleanup for ${artifact.plan.header.id} failed: ${messageOf(error)}`)
      }
    }
    this.announceRemoval(plans)
    this.log('info', `moved ${sessionId} (${artifacts.length} session${artifacts.length === 1 ? '' : 's'}) to Trash entry ${entryId}`)
    return { entryId, trashed: true, sessionIds: plans.map(plan => plan.header.id), warnings }
  }

  /** Every stored and live header, including children not yet materialized. */
  async collectHeaders(persistence, sessions) {
    const headers = new Map()
    for (const snapshot of await persistence.list()) {
      const header = snapshot?.header
      if (header && typeof header.id === 'string') headers.set(header.id, header)
    }
    if (typeof sessions?.list === 'function') {
      for (const session of sessions.list()) {
        const header = session?.header
        if (header && typeof header.id === 'string') headers.set(header.id, header)
      }
    }
    return headers
  }

  /**
   * Depth-first root followed by its durable hidden descendants. Subagent
   * Sessions and side conversations have no sidebar row of their own; leaving
   * either behind would orphan history the sidebar can no longer reach.
   */
  hiddenFamily(rootHeader, headers) {
    const children = new Map()
    for (const header of headers.values()) {
      if ((header.origin !== 'subagent' && header.origin !== 'side')
        || typeof header.parentSession !== 'string') continue
      const bucket = children.get(header.parentSession)
      if (bucket === undefined) children.set(header.parentSession, [header])
      else bucket.push(header)
    }
    const ordered = []
    const seen = new Set()
    const visit = (header, depth) => {
      if (header === undefined || seen.has(header.id)) return
      if (depth > 64 || ordered.length >= 500) return
      seen.add(header.id)
      ordered.push(header)
      for (const child of children.get(header.id) ?? []) visit(child, depth + 1)
    }
    visit(rootHeader, 0)
    return ordered
  }

  /** Workspace membership and registry-global flags captured before trashing. */
  captureWorkspace(registry, sessionId) {
    const workspaceIds = []
    const workspacePaths = []
    let archived = false
    let pinned = false
    try {
      if (Array.isArray(registry?.archivedSessionIds)) archived = registry.archivedSessionIds.includes(sessionId)
      if (Array.isArray(registry?.pinnedSessionIds)) pinned = registry.pinnedSessionIds.includes(sessionId)
    } catch {
      // A missing registry loses only restoration hints; flags stay false.
    }
    try {
      for (const workspace of registry?.list?.() ?? []) {
        if (!Array.isArray(workspace?.sessionIds) || !workspace.sessionIds.includes(sessionId)) continue
        workspaceIds.push(workspace.id)
        if (typeof workspace.path === 'string' && !workspacePaths.includes(workspace.path)) {
          workspacePaths.push(workspace.path)
        }
      }
    } catch {
      // Unavailable workspace accounting only means the restored session is ungrouped.
    }
    return { workspaceIds, workspacePaths, archived, pinned }
  }

  /** Ask the active-work providers what is still running for every target. */
  async activityOf(plans) {
    if (typeof this.ctx.waterfall !== 'function') return []
    const active = []
    for (const plan of plans) {
      let activity
      try {
        activity = await this.ctx.waterfall(
          'workspace/session-activity',
          { sessionId: plan.header.id },
          () => Promise.resolve([]),
        )
      } catch (error) {
        throw new TrashError('activity-check-failed', 'The session activity could not be checked. Nothing was moved.', 500)
      }
      if (Array.isArray(activity) && activity.length > 0) {
        active.push({ sessionId: plan.header.id, activity })
      }
    }
    return active
  }

  /**
   * Confirm that every live Session/Agent in the set exposes the ownership
   * capabilities this version uses to close and detach it safely.
   */
  assertLiveCapabilities(plans, sessions, agents) {
    for (const plan of plans) {
      const { session, agent, header } = plan
      if (session !== undefined) {
        const sessionEntry = sessions?.store instanceof Map ? sessions.store.get(header.id) : undefined
        if (sessionEntry === undefined || typeof sessionEntry.detach !== 'function'
          || typeof session.data?.close !== 'function') {
          throw new TrashError(
            'unsupported-runtime',
            'This DSH version keeps live sessions in a form this plugin cannot safely close. Nothing was moved.',
            501,
          )
        }
      }
      if (agent !== undefined) {
        const agentEntry = agents?.store instanceof Map ? agents.store.get(header.id) : undefined
        if (agentEntry === undefined || agentEntry.agent !== agent
          || typeof agents.detachEntered !== 'function'
          || typeof agent.scope?.dispose !== 'function'
          || typeof agent.whenIdle !== 'function'
          || typeof agent.cancel !== 'function'
          || typeof agent.session?.data?.close !== 'function') {
          throw new TrashError(
            'unsupported-runtime',
            'This DSH version keeps live agents in a form this plugin cannot safely close. Nothing was moved.',
            501,
          )
        }
      }
    }
  }

  /**
   * Stop one live Agent/session, flush its write handle, close it, and detach
   * both registries. This mirrors the official AgentHandle teardown order so a
   * moved directory is no longer a live writer target.
   * @returns whether the Session Store emitted its normal disposal event.
   */
  async closeLiveSession(plan, sessions, warnings) {
    const { session, agent } = plan
    let emitted = false
    if (agent !== undefined) {
      try {
        if (agent.status === 'running') agent.cancel({ kind: 'disposed' }, { keepInbox: true })
      } catch (error) {
        warnings.push(`cancel ${plan.header.id}: ${messageOf(error)}`)
      }
      try {
        await withTimeout(Promise.resolve(agent.whenIdle?.()), SESSION_IDLE_TIMEOUT_MS, 'session-busy')
      } catch (error) {
        if (error instanceof TrashError) throw error
        warnings.push(`wait for idle ${plan.header.id}: ${messageOf(error)}`)
      }
    }
    if (session !== undefined) {
      try {
        await sessions?.flush?.(session)
      } catch (error) {
        throw new TrashError('storage-error', 'The session queued writes could not be flushed. Nothing was moved.', 500)
      }
    }
    if (agent !== undefined) {
      try {
        await agent.scope?.dispose?.()
      } catch (error) {
        warnings.push(`scope ${plan.header.id}: ${messageOf(error)}`)
      }
      try {
        await agent.session?.data?.close?.()
      } catch (error) {
        warnings.push(`close ${plan.header.id}: ${messageOf(error)}`)
      }
    } else if (session !== undefined) {
      try {
        await session.data?.close?.()
      } catch (error) {
        warnings.push(`close ${plan.header.id}: ${messageOf(error)}`)
      }
    }

    const agents = serviceOf(this.ctx, 'agents')
    if (agent !== undefined) {
      try {
        const store = agents?.store
        const entry = store instanceof Map ? store.get(plan.header.id) : undefined
        if (entry !== undefined && entry.agent === agent) {
          if (typeof agents.detachEntered === 'function') agents.detachEntered(entry)
          else store.delete(plan.header.id)
        }
      } catch (error) {
        warnings.push(`detach agent ${plan.header.id}: ${messageOf(error)}`)
      }
    }
    if (session !== undefined) {
      try {
        const store = sessions?.store
        const entry = store instanceof Map ? store.get(plan.header.id) : undefined
        if (entry !== undefined && entry.session === session) {
          if (typeof entry.detach === 'function') entry.detach()
          else store.delete(plan.header.id)
          emitted = true
        }
      } catch (error) {
        warnings.push(`detach session ${plan.header.id}: ${messageOf(error)}`)
      }
    }
    return emitted
  }

  /** Remove workspace accounting, archive/pin flags, and leftover file markers. */
  async forgetSessions(plans, warnings) {
    const registry = serviceOf(this.ctx, 'workspaceRegistry')
    for (const plan of plans) {
      const id = plan.header.id
      try {
        for (const workspace of registry?.list?.() ?? []) {
          if (Array.isArray(workspace.sessionIds) && workspace.sessionIds.includes(id)
            && typeof workspace.detachSession === 'function') {
            await workspace.detachSession(id)
          }
        }
      } catch (error) {
        warnings.push(`workspace detach ${id}: ${messageOf(error)}`)
      }
      for (const [method, label] of [['unarchiveSession', 'unarchive'], ['unpinSession', 'unpin']]) {
        try {
          if (typeof registry?.[method] === 'function') await registry[method](id)
        } catch (error) {
          warnings.push(`workspace ${label} ${id}: ${messageOf(error)}`)
        }
      }
      await this.dropAutoResumeMarker(id, warnings)
    }
  }

  /** Tell open Clients that these Sessions left the visible catalog. */
  announceRemoval(plans) {
    if (typeof this.ctx.emit !== 'function') return
    for (const plan of plans) {
      if (plan.removedFromStore === true) continue
      try {
        this.ctx.emit('api-session/removed', plan.header.id)
      } catch (error) {
        this.log('warn', `removal notice for ${plan.header.id} failed: ${messageOf(error)}`)
      }
    }
  }

  /** Drop the derived projection checkpoint for one gone Session. */
  async dropProjectionCache(sessionId) {
    const domain = serviceOf(this.ctx, 'storageDomain')?.get?.('session_projcache')
    if (domain === undefined || typeof domain.table !== 'function') return
    await domain.table('sessions').delete(sessionId)
  }

  /** Drop a crash/continuation marker so a trashed Session is never auto-resumed later. */
  async dropAutoResumeMarker(sessionId, warnings) {
    try {
      const domain = serviceOf(this.ctx, 'storageDomain')?.get?.('session_auto_resume')
      if (domain !== undefined && typeof domain.table === 'function') {
        await domain.table('running').delete(sessionId)
      }
    } catch (error) {
      (warnings ?? []).push(`auto-resume marker for ${sessionId}: ${messageOf(error)}`)
    }
  }

  /** Restore one Trash entry by id. */
  restore(entryId) {
    return this.enqueue(() => this.restoreEntryNow(requireEntryId(entryId)))
  }

  /** Restore every valid entry, keeping going when one entry refuses. */
  restoreAll() {
    return this.enqueue(async () => {
      const root = await openTrash(false)
      const entries = await readEntries(root)
      let restored = 0
      const failures = []
      const warnings = []
      for (const entry of entries) {
        try {
          const outcome = await this.restoreEntryNow(entry.id)
          restored += 1
          if (Array.isArray(outcome.warnings) && outcome.warnings.length > 0) {
            warnings.push(...outcome.warnings)
          }
        } catch (error) {
          const refusal = error instanceof TrashError
            ? error
            : new TrashError('restore-failed', 'This Trash entry could not be restored.', 500)
          failures.push({ id: entry.id, code: refusal.code, message: refusal.message })
        }
      }
      return { restored, failures, warnings }
    })
  }

  /** Read, validate, and move one entry back to the Session Store. */
  async restoreEntryNow(entryId) {
    const { persistence, sessionsRoot, registry } = await this.storeContext()
    const sessions = serviceOf(this.ctx, 'sessions')
    const agents = serviceOf(this.ctx, 'agents')
    const root = await openTrash(false)
    if (root === null) throw new TrashError('entry-not-found', 'This Trash entry no longer exists.', 404)
    const entryDir = join(root, entryId)
    if (!isInside(root, entryDir)) throw new TrashError('invalid-request', 'A valid Trash entry id is required.', 400)
    const meta = await readMeta(entryDir, entryId)
    if (meta === null) throw new TrashError('entry-not-found', 'This Trash entry no longer exists.', 404)

    const sessionsForRestore = []
    for (const record of meta.sessions) {
      const source = join(entryDir, DATA_DIR, record.dataDir)
      const target = resolve(sessionsRoot, record.relativeDir)
      if (!isInside(sessionsRoot, target)) {
        throw new TrashError('restore-incomplete', 'This Trash entry points outside the session store.', 409)
      }
      let sourceInfo
      try {
        sourceInfo = await fsp.lstat(source)
      } catch (error) {
        if (error?.code === 'ENOENT') {
          throw new TrashError('restore-incomplete', 'The session files for this Trash entry are incomplete.', 409)
        }
        throw error
      }
      if (!sourceInfo.isDirectory() || sourceInfo.isSymbolicLink()) {
        throw new TrashError('restore-incomplete', 'This Trash entry contains an unsafe session path.', 409)
      }
      if (await pathExists(target)) {
        throw new TrashError('restore-conflict', 'A directory with this session path already exists. Nothing was restored.', 409)
      }
      if (sessions?.get?.(record.sessionId) !== undefined || agents?.get?.(record.sessionId) !== undefined) {
        throw new TrashError('restore-conflict', 'A session with this ID is still live. Nothing was restored.', 409)
      }
      let existing
      try {
        existing = await persistence.stat(record.sessionId)
      } catch (error) {
        throw new TrashError('restore-failed', 'The session store could not verify this restore. Nothing was restored.', 500)
      }
      if (existing !== undefined) {
        throw new TrashError('restore-conflict', 'A session with this ID already exists. Nothing was restored.', 409)
      }
      sessionsForRestore.push({ record, source, target })
    }

    const restored = []
    try {
      for (const item of sessionsForRestore) {
        await fsp.mkdir(dirname(item.target), { recursive: true })
        await moveDirectory(item.source, item.target)
        restored.push(item)
      }
    } catch (error) {
      for (const item of restored.reverse()) {
        try {
          await moveDirectory(item.target, item.source)
        } catch (rollbackError) {
          this.log('warn', `restore rollback of ${item.target} failed: ${messageOf(rollbackError)}`)
        }
      }
      throw new TrashError('restore-failed', 'The session files could not be restored. Nothing was restored.', 500)
    }

    await fsp.rm(entryDir, { recursive: true, force: true }).catch((error) => {
      this.log('warn', `Trash entry ${entryId} could not be removed after restore: ${messageOf(error)}`)
    })

    const warnings = []
    for (const item of restored) {
      await this.reattachSession(item.record, registry, warnings)
    }
    this.log('info', `restored Trash entry ${entryId} (${restored.length} session${restored.length === 1 ? '' : 's'})`)
    return { id: entryId, sessionIds: restored.map(item => item.record.sessionId), warnings }
  }

  /** Put one restored Session back into its Workspaces and archive/pin flags. */
  async reattachSession(record, registry, warnings) {
    const id = record.sessionId
    // Clear any leftovers from a previous interrupted cleanup before
    // re-applying the captured state.
    for (const [method, label] of [['unarchiveSession', 'unarchive'], ['unpinSession', 'unpin']]) {
      try {
        if (typeof registry?.[method] === 'function') await registry[method](id)
      } catch (error) {
        warnings.push(`workspace ${label} ${id}: ${messageOf(error)}`)
      }
    }

    const attempted = new Set()
    for (const workspaceId of record.workspaceIds) {
      const workspace = registry?.get?.(workspaceId)
      if (workspace === undefined || typeof workspace.attachSession !== 'function') continue
      attempted.add(workspace.id)
      try {
        await workspace.attachSession(id)
      } catch (error) {
        warnings.push(`workspace reattach ${id}: ${messageOf(error)}`)
      }
    }
    for (const workspacePath of record.workspacePaths) {
      if (attempted.size > 0) break
      try {
        const workspace = await registry?.resolveByPath?.(workspacePath)
        if (workspace === undefined || attempted.has(workspace.id)) continue
        attempted.add(workspace.id)
        await workspace.attachSession(id)
      } catch (error) {
        warnings.push(`workspace path reattach ${id}: ${messageOf(error)}`)
      }
    }

    if (record.archived === true) {
      try {
        if (typeof registry?.archiveSession === 'function') await registry.archiveSession(id, { stopActivity: true })
      } catch (error) {
        warnings.push(`restore archive flag ${id}: ${messageOf(error)}`)
      }
    } else if (record.pinned === true) {
      try {
        if (typeof registry?.pinSession === 'function') await registry.pinSession(id)
      } catch (error) {
        warnings.push(`restore pin flag ${id}: ${messageOf(error)}`)
      }
    }
  }

  /** Permanently remove one Trash entry. */
  purge(entryId) {
    return this.enqueue(() => this.purgeEntryNow(requireEntryId(entryId)))
  }

  /** Delete one entry's data and metadata for good. */
  async purgeEntryNow(entryId) {
    const root = await openTrash(false)
    if (root === null) throw new TrashError('entry-not-found', 'This Trash entry no longer exists.', 404)
    const entryDir = join(root, entryId)
    if (!isInside(root, entryDir)) throw new TrashError('invalid-request', 'A valid Trash entry id is required.', 400)
    const meta = await readMeta(entryDir, entryId)
    if (meta === null) throw new TrashError('entry-not-found', 'This Trash entry no longer exists.', 404)
    try {
      await fsp.rm(entryDir, { recursive: true, force: true })
    } catch {
      throw new TrashError('purge-failed', 'This Trash entry could not be deleted.', 500)
    }
    for (const session of meta.sessions) {
      try {
        await this.dropProjectionCache(session.sessionId)
      } catch (error) {
        this.log('warn', `projection cache cleanup for ${session.sessionId} failed: ${messageOf(error)}`)
      }
      await this.dropAutoResumeMarker(session.sessionId)
    }
    this.log('info', `permanently deleted Trash entry ${entryId} (${meta.sessions.length} session${meta.sessions.length === 1 ? '' : 's'})`)
    return { id: entryId, removed: meta.sessions.length }
  }

  /** Permanently delete every valid Trash entry. */
  empty() {
    return this.enqueue(async () => {
      const root = await openTrash(false)
      const entries = await readEntries(root)
      let deleted = 0
      const failures = []
      for (const entry of entries) {
        try {
          await fsp.rm(entry.dir, { recursive: true, force: true })
          deleted += 1
          for (const session of entry.meta.sessions) {
            try {
              await this.dropProjectionCache(session.sessionId)
            } catch {
              // Derived data only.
            }
            await this.dropAutoResumeMarker(session.sessionId)
          }
        } catch (error) {
          failures.push({ id: entry.id, code: 'purge-failed', message: 'This Trash entry could not be deleted.' })
        }
      }
      this.log('info', `emptied Trash: ${deleted} entr${deleted === 1 ? 'y' : 'ies'} deleted${failures.length ? `, ${failures.length} failed` : ''}`)
      return { deleted, failures }
    })
  }
}

/** A header cwd is display data only; never let a non-string reach JSON metadata. */
function cleanCwd(value) {
  return typeof value === 'string' && !value.includes('\0') ? value : ''
}

// ---------------------------------------------------------------------------
// HTTP routes
// ---------------------------------------------------------------------------

/** Read at most MAX_BODY_BYTES of a JSON object body. */
async function readJsonBody(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > MAX_BODY_BYTES) {
      throw new TrashError('payload-too-large', 'The request body is too large.', 413)
    }
    chunks.push(buffer)
  }
  if (size === 0) return {}
  let parsed
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new TrashError('invalid-json', 'The request body is not valid JSON.', 400)
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new TrashError('invalid-request', 'The request body must be a JSON object.', 400)
  }
  return parsed
}

/** One JSON response with no-store caching. */
function sendJson(response, status, payload) {
  if (response.writableEnded || response.headersSent) return
  const body = JSON.stringify(payload)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  })
  response.end(body)
}

/** Shape an error into the Client's stable wire envelope. */
function errorBody(error) {
  if (error instanceof TrashError) {
    return {
      status: error.status,
      body: { ok: false, code: error.code, message: error.message, ...error.details },
    }
  }
  return {
    status: 500,
    body: { ok: false, code: 'internal-error', message: 'The Trash operation failed.' },
  }
}

/**
 * One authenticated same-origin handler. Trash can remove user data, so it is
 * deliberately owner-only and unavailable to Remote Peer principals.
 */
async function handleRequest(ctx, trash, request, response, peer) {
  try {
    if (peer === undefined || peer.principal?.kind !== 'owner') {
      throw new TrashError('not-owner', 'Only the owner of this DSH instance can manage Trash.', 403)
    }
    const url = new URL(request.url ?? '/', 'http://localhost')
    if (!url.pathname.startsWith(`${ROUTE_PREFIX}/`)) {
      throw new TrashError('not-found', 'Unknown Trash endpoint.', 404)
    }
    const action = url.pathname.slice(ROUTE_PREFIX.length + 1)
    if (action === 'state') {
      if (request.method !== 'GET') throw new TrashError('method-not-allowed', 'Use GET for this endpoint.', 405)
      const state = await trash.list()
      sendJson(response, 200, { ok: true, ...state })
      return
    }
    if (request.method !== 'POST') {
      throw new TrashError('method-not-allowed', 'Use POST for this endpoint.', 405)
    }

    if (action === 'delete') {
      const body = await readJsonBody(request)
      const result = await trash.remove(body.sessionId, {
        title: body.title,
        stopActivity: body.stopActivity === true,
      })
      sendJson(response, 200, { ok: true, ...result })
      return
    }
    if (action === 'restore') {
      const body = await readJsonBody(request)
      const result = await trash.restore(body.id)
      sendJson(response, 200, { ok: true, ...result })
      return
    }
    if (action === 'restore-all') {
      const result = await trash.restoreAll()
      sendJson(response, 200, { ok: true, ...result })
      return
    }
    if (action === 'purge') {
      const body = await readJsonBody(request)
      const result = await trash.purge(body.id)
      sendJson(response, 200, { ok: true, ...result })
      return
    }
    if (action === 'empty') {
      const result = await trash.empty()
      sendJson(response, 200, { ok: true, ...result })
      return
    }
    throw new TrashError('not-found', 'Unknown Trash endpoint.', 404)
  } catch (error) {
    const { status, body } = errorBody(error)
    if (status >= 500) {
      ctx.logger?.warn?.(`[session-trash] ${request.method ?? 'request'} failed: ${messageOf(error)}`)
    }
    sendJson(response, status, body)
  }
}

/**
 * Mount the Trash routes and service.
 * @param {object} ctx Host Cordis context.
 */
export function apply(ctx) {
  const trash = new SessionTrash(ctx)
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: ROUTE_PREFIX,
    auth: 'required',
    handler: (request, response, peer) => handleRequest(ctx, trash, request, response, peer),
  }), 'dsh-session-trash: Trash routes')
}
