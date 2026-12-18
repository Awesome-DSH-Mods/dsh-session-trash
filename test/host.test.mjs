import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'

import { apply, ROUTE_PREFIX, SessionTrash, TrashError } from '../index.js'

class FakePersistence {
  constructor(root) {
    this.root = root
    this.records = new Map()
    this.config = { root }
  }

  add(header, relativeDir) {
    this.records.set(header.id, { header, relativeDir })
  }

  async stat(id) {
    const record = this.records.get(id)
    if (record === undefined) return undefined
    const file = join(this.root, record.relativeDir, 'session.v4.jsonl.zstd')
    if (!existsSync(file)) return undefined
    return {
      header: record.header,
      location: { kind: 'jsonl', path: file },
      sizeBytes: 1,
    }
  }

  async list() {
    const snapshots = []
    for (const id of this.records.keys()) {
      const snapshot = await this.stat(id)
      if (snapshot !== undefined) snapshots.push(snapshot)
    }
    return snapshots
  }
}

class FakeWorkspace {
  constructor(id, path, title, members) {
    this.id = id
    this.path = path
    this.title = title
    this.members = [...members]
  }

  get sessionIds() {
    return [...this.members]
  }

  async attachSession(id) {
    if (!this.members.includes(id)) this.members.unshift(id)
  }

  async detachSession(id) {
    this.members = this.members.filter(member => member !== id)
  }
}

class FakeRegistry {
  constructor() {
    this.workspaces = []
    this.archived = []
    this.pinned = []
  }

  addWorkspace(id, path, title, members = []) {
    const workspace = new FakeWorkspace(id, path, title, members)
    this.workspaces.push(workspace)
    return workspace
  }

  list() {
    return [...this.workspaces]
  }

  get(id) {
    return this.workspaces.find(workspace => workspace.id === id)
  }

  async resolveByPath(path) {
    return this.workspaces.find(workspace => workspace.path === path)
  }

  get archivedSessionIds() {
    return [...this.archived]
  }

  get pinnedSessionIds() {
    return [...this.pinned]
  }

  seedArchived(ids) {
    this.archived = [...ids]
  }

  seedPinned(ids) {
    this.pinned = [...ids]
  }

  async archiveSession(id) {
    if (!this.archived.includes(id)) this.archived.push(id)
    this.pinned = this.pinned.filter(value => value !== id)
  }

  async unarchiveSession(id) {
    this.archived = this.archived.filter(value => value !== id)
  }

  async pinSession(id) {
    if (!this.pinned.includes(id)) this.pinned.unshift(id)
  }

  async unpinSession(id) {
    this.pinned = this.pinned.filter(value => value !== id)
  }
}

class FakeSessions {
  constructor(ctx) {
    this.ctx = ctx
    this.store = new Map()
    this.flushed = []
  }

  addLive(session) {
    const entry = {
      id: session.id,
      session,
      announcement: 'complete',
      detach: () => {
        if (this.store.get(session.id) !== entry) return
        this.store.delete(session.id)
        this.ctx.emit('session/disposed', session)
      },
    }
    this.store.set(session.id, entry)
    return entry
  }

  get(id) {
    return this.store.get(id)?.session
  }

  list() {
    return [...this.store.values()].map(entry => entry.session)
  }

  async flush(session) {
    this.flushed.push(session.id)
    return true
  }
}

class FakeAgents {
  constructor(ctx) {
    this.ctx = ctx
    this.store = new Map()
  }

  addLive(agent) {
    this.store.set(agent.id, { id: agent.id, agent, announced: true })
    return agent
  }

  get(id) {
    return this.store.get(id)?.agent
  }

  list() {
    return [...this.store.values()].map(entry => entry.agent)
  }

  detachEntered(entry) {
    if (this.store.get(entry.id) !== entry) return
    this.store.delete(entry.id)
    this.ctx.emit('agent/disposed', { agent: entry.agent })
  }
}

async function harness(t, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-session-trash-'))
  const home = join(root, 'home')
  const sessionsRoot = join(home, 'sessions')
  const project = join(root, 'project')
  await mkdir(sessionsRoot, { recursive: true })
  await mkdir(project, { recursive: true })
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home

  const services = {}
  const emitted = []
  const stopRequests = []
  const projectionCacheDeletes = []
  const autoResumeDeletes = []
  const ctx = {
    logger: { info() {}, warn() {}, debug() {} },
    get(name) {
      return services[name]
    },
    emit(name, ...args) {
      emitted.push({ name, args })
    },
    async waterfall(name, request, next) {
      if (name === 'workspace/session-activity') {
        return services.activity === undefined ? [] : services.activity(request)
      }
      return next()
    },
    async parallel(name, request) {
      stopRequests.push({ name, request })
      if (services.onStop !== undefined) await services.onStop(request)
    },
  }

  const persistence = new FakePersistence(sessionsRoot)
  const registry = new FakeRegistry()
  const sessions = new FakeSessions(ctx)
  const agents = new FakeAgents(ctx)
  const storageDomain = {
    get(name) {
      if (name === 'session_projcache') {
        return {
          table(tableName) {
            assert.equal(tableName, 'sessions')
            return {
              async delete(id) {
                projectionCacheDeletes.push(id)
              },
            }
          },
        }
      }
      if (name === 'session_auto_resume') {
        return {
          table(tableName) {
            assert.equal(tableName, 'running')
            return {
              async delete(id) {
                autoResumeDeletes.push(id)
              },
            }
          },
        }
      }
      return undefined
    },
  }
  Object.assign(services, {
    sessionPersistence: persistence,
    workspaceRegistry: registry,
    sessions,
    agents,
    storageDomain,
  })
  if (options.noConfig === true) delete persistence.config

  t.after(async () => {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    await rm(root, { recursive: true, force: true })
  })

  async function addSession(id, options = {}) {
    const cwd = options.cwd ?? project
    const relativeDir = options.relativeDir ?? `--project--/${id}`
    const directory = join(sessionsRoot, relativeDir)
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, 'session.v4.jsonl.zstd'), `session ${id}\n`, 'utf8')
    const header = {
      id,
      cwd,
      ...(options.origin === undefined ? {} : { origin: options.origin }),
      ...(options.parentSession === undefined ? {} : { parentSession: options.parentSession }),
    }
    persistence.add(header, relativeDir)
    if (options.workspace !== undefined) {
      options.workspace.members.unshift(id)
    }
    return { id, header, directory, relativeDir }
  }

  function addLive(sessionId, header, options = {}) {
    const session = {
      id: sessionId,
      header,
      data: {
        closed: 0,
        async close() { this.closed += 1 },
      },
    }
    sessions.addLive(session)
    const flags = { cancelled: 0, disposed: 0, idleWaited: 0 }
    const agent = options.agent === false
      ? undefined
      : agents.addLive({
          id: sessionId,
          session,
          status: options.running === false ? 'idle' : 'running',
          flags,
          cancel() { flags.cancelled += 1 },
          async whenIdle() { flags.idleWaited += 1 },
          scope: { async dispose() { flags.disposed += 1 } },
        })
    return { session, agent, flags }
  }

  function route() {
    const registered = []
    const webServer = {
      register(routeDefinition) {
        registered.push(routeDefinition)
        return () => {}
      },
    }
    const routeCtx = {
      ...ctx,
      webServer,
      effect(callback) {
        callback()
        return () => {}
      },
    }
    apply(routeCtx)
    assert.equal(registered.length, 1)
    return registered[0]
  }

  return {
    root, home, sessionsRoot, project, ctx, persistence, registry, sessions, agents,
    emitted, stopRequests, projectionCacheDeletes, autoResumeDeletes, addSession, addLive, route,
  }
}

function readJson(path) {
  return readFile(path, 'utf8').then(text => JSON.parse(text))
}

function parseBody(response) {
  return response.body === '' ? null : JSON.parse(response.body)
}

function makeRequest(method, url, body) {
  const stream = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
  stream.method = method
  stream.url = url
  stream.headers = { 'content-type': 'application/json' }
  return stream
}

function makeResponse() {
  const response = {
    status: 0,
    headers: {},
    body: '',
    headersSent: false,
    writableEnded: false,
    writeHead(status, headers) {
      this.status = status
      this.headers = headers
      this.headersSent = true
      return this
    },
    end(chunk) {
      if (chunk !== undefined) this.body += chunk.toString()
      this.writableEnded = true
    },
  }
  return response
}

test('moves a Session with its hidden subagent and side descendants into Trash and restores it', async (t) => {
  const h = await harness(t)
  const trash = new SessionTrash(h.ctx)
  const workspace = h.registry.addWorkspace('workspace-alpha', h.project, 'Project', [])
  const parent = await h.addSession('session-parent', { workspace })
  const child = await h.addSession('session-child', {
    origin: 'subagent', parentSession: parent.id, workspace,
  })
  const side = await h.addSession('session-side', {
    origin: 'side', parentSession: parent.id, workspace,
  })
  const rewind = await h.addSession('session-rewind', {
    origin: 'rewind', parentSession: parent.id, workspace,
  })
  const sibling = await h.addSession('session-sibling', { workspace })
  h.registry.seedPinned([parent.id])

  const initialState = await trash.list()
  assert.deepEqual(initialState, { items: [], totalBytes: 0 })

  const result = await trash.remove(parent.id, { title: 'A conversation' })
  assert.equal(result.trashed, true)
  assert.equal(typeof result.entryId, 'string')
  assert.deepEqual(new Set(result.sessionIds), new Set([parent.id, child.id, side.id]))
  assert.equal(existsSync(parent.directory), false)
  assert.equal(existsSync(child.directory), false)
  assert.equal(existsSync(side.directory), false)
  assert.equal(existsSync(rewind.directory), true)
  assert.equal(existsSync(sibling.directory), true)
  assert.equal(workspace.sessionIds.includes(parent.id), false)
  assert.equal(workspace.sessionIds.includes(child.id), false)
  assert.equal(workspace.sessionIds.includes(side.id), false)
  assert.equal(workspace.sessionIds.includes(rewind.id), true)
  assert.equal(workspace.sessionIds.includes(sibling.id), true)
  assert.deepEqual(h.registry.pinnedSessionIds, [])
  assert.ok(h.projectionCacheDeletes.includes(parent.id))
  assert.ok(h.projectionCacheDeletes.includes(child.id))
  assert.ok(h.projectionCacheDeletes.includes(side.id))
  assert.ok(h.autoResumeDeletes.includes(parent.id))
  assert.ok(h.autoResumeDeletes.includes(child.id))
  assert.ok(h.autoResumeDeletes.includes(side.id))
  assert.ok(h.emitted.some(event => event.name === 'api-session/removed' && event.args[0] === parent.id))
  assert.ok(h.emitted.some(event => event.name === 'api-session/removed' && event.args[0] === child.id))
  assert.ok(h.emitted.some(event => event.name === 'api-session/removed' && event.args[0] === side.id))
  assert.equal(h.emitted.some(event => event.name === 'api-session/removed' && event.args[0] === rewind.id), false)

  const entryDir = join(h.home, 'data', 'dsh-session-trash', result.entryId)
  const meta = await readJson(join(entryDir, 'meta.json'))
  assert.equal(meta.title, 'A conversation')
  assert.equal(meta.pinned, true)
  assert.equal(meta.sessions.length, 3)
  assert.equal(existsSync(join(entryDir, 'data', 'session-parent', 'session.v4.jsonl.zstd')), true)
  assert.equal(existsSync(join(entryDir, 'data', 'session-child', 'session.v4.jsonl.zstd')), true)
  assert.equal(existsSync(join(entryDir, 'data', 'session-side', 'session.v4.jsonl.zstd')), true)

  const listed = await trash.list()
  assert.equal(listed.items.length, 1)
  assert.equal(listed.items[0].id, result.entryId)
  assert.equal(listed.items[0].title, 'A conversation')
  assert.equal(listed.items[0].sessionCount, 3)
  assert.equal(listed.items[0].pinned, true)
  assert.equal(listed.items[0].cwd, h.project)
  assert.ok(listed.totalBytes > 0)

  const restored = await trash.restore(result.entryId)
  assert.deepEqual(new Set(restored.sessionIds), new Set([parent.id, child.id, side.id]))
  assert.equal(existsSync(parent.directory), true)
  assert.equal(existsSync(child.directory), true)
  assert.equal(existsSync(side.directory), true)
  assert.equal(await readFile(join(parent.directory, 'session.v4.jsonl.zstd'), 'utf8'), `session ${parent.id}\n`)
  assert.equal(workspace.sessionIds.includes(parent.id), true)
  assert.equal(workspace.sessionIds.includes(child.id), true)
  assert.equal(workspace.sessionIds.includes(side.id), true)
  assert.deepEqual(h.registry.pinnedSessionIds, [parent.id])
  assert.equal(existsSync(entryDir), false)
  assert.equal((await trash.list()).items.length, 0)
})

test('restores archived state and archive membership on restore', async (t) => {
  const h = await harness(t)
  const trash = new SessionTrash(h.ctx)
  const workspace = h.registry.addWorkspace('workspace-alpha', h.project, 'Project', [])
  const session = await h.addSession('session-archived', { workspace })
  h.registry.seedArchived([session.id])
  h.registry.seedPinned([])

  const result = await trash.remove(session.id, { title: 'Archived one' })
  assert.equal(result.trashed, true)
  assert.deepEqual(h.registry.archivedSessionIds, [])
  const entry = (await trash.list()).items[0]
  assert.equal(entry.archived, true)
  assert.equal(entry.pinned, false)

  await trash.restore(result.entryId)
  assert.deepEqual(h.registry.archivedSessionIds, [session.id])
  assert.deepEqual(h.registry.pinnedSessionIds, [])
  assert.equal((await trash.list()).items.length, 0)
})

test('uses the activity seam as a gate and stops work only after confirmation', async (t) => {
  const h = await harness(t)
  const trash = new SessionTrash(h.ctx)
  const workspace = h.registry.addWorkspace('workspace-alpha', h.project, 'Project', [])
  const session = await h.addSession('session-active', { workspace })
  const activity = [{ kind: 'turn' }]
  // Rebuild a harness-local activity surface by replacing waterfall directly.
  const originalWaterfall = h.ctx.waterfall
  h.ctx.waterfall = async (name, request, next) => (
    name === 'workspace/session-activity' ? activity : originalWaterfall(name, request, next)
  )

  await assert.rejects(
    () => trash.remove(session.id, { title: 'Active click' }),
    error => error instanceof TrashError && error.code === 'session-active' && error.status === 409
      && Array.isArray(error.details.active),
  )
  assert.equal(existsSync(session.directory), true)
  assert.equal(h.stopRequests.length, 0)
  assert.equal(h.emitted.length, 0)

  const result = await trash.remove(session.id, { title: 'Confirmed', stopActivity: true })
  assert.equal(result.trashed, true)
  assert.ok(h.stopRequests.some(request => request.name === 'workspace/session-stop' && request.request.sessionId === session.id))
  assert.equal(existsSync(session.directory), false)
})

test('closes a live writer before moving and restores the same directory later', async (t) => {
  const h = await harness(t)
  const trash = new SessionTrash(h.ctx)
  const workspace = h.registry.addWorkspace('workspace-alpha', h.project, 'Project', [])
  const session = await h.addSession('session-live', { workspace })
  const live = h.addLive(session.id, session.header, { running: true })

  const result = await trash.remove(session.id, { title: 'Live one' })
  assert.equal(result.trashed, true)
  assert.ok(h.sessions.flushed.includes(session.id))
  assert.equal(live.flags.cancelled, 1)
  assert.equal(live.flags.idleWaited, 1)
  assert.equal(live.flags.disposed, 1)
  assert.equal(live.session.data.closed, 1)
  assert.equal(h.sessions.get(session.id), undefined)
  assert.equal(h.agents.get(session.id), undefined)
  assert.ok(h.emitted.some(event => event.name === 'session/disposed' && event.args[0] === live.session))
  assert.equal(existsSync(session.directory), false)

  const restored = await trash.restore(result.entryId)
  assert.deepEqual(restored.sessionIds, [session.id])
  assert.equal(existsSync(session.directory), true)
  assert.equal(workspace.sessionIds.includes(session.id), true)
})

test('reports a distinct failure when live-session teardown succeeded but the move could not start', async (t) => {
  const h = await harness(t)
  const trash = new SessionTrash(h.ctx)
  const workspace = h.registry.addWorkspace('workspace-alpha', h.project, 'Project', [])
  const session = await h.addSession('session-move-fails', { workspace })
  const live = h.addLive(session.id, session.header, { running: true })
  await mkdir(join(h.home, 'data'), { recursive: true })
  await writeFile(join(h.home, 'data', 'dsh-session-trash'), 'not a directory', 'utf8')

  await assert.rejects(
    () => trash.remove(session.id, { title: 'Stopped but not moved' }),
    error => error instanceof TrashError && error.code === 'delete-after-stop' && error.status === 500,
  )
  assert.equal(live.session.data.closed, 1)
  assert.equal(h.sessions.get(session.id), undefined)
  assert.equal(existsSync(join(session.directory, 'session.v4.jsonl.zstd')), true)
})

test('refuses to stop a live Session when the runtime ownership API is not recognized', async (t) => {
  const h = await harness(t)
  const trash = new SessionTrash(h.ctx)
  const workspace = h.registry.addWorkspace('workspace-alpha', h.project, 'Project', [])
  const session = await h.addSession('session-unsupported', { workspace })
  const live = h.addLive(session.id, session.header, { running: true })
  live.agent.whenIdle = undefined

  await assert.rejects(
    () => trash.remove(session.id, { title: 'Live' }),
    error => error instanceof TrashError && error.code === 'unsupported-runtime' && error.status === 501,
  )
  assert.equal(live.flags.cancelled, 0)
  assert.equal(h.stopRequests.length, 0)
  assert.equal(h.sessions.get(session.id), live.session)
  assert.equal(existsSync(session.directory), true)
  assert.equal((await trash.list()).items.length, 0)
})

test('removes an unmaterialized Session without creating an un-restorable Trash entry', async (t) => {
  const h = await harness(t)
  const trash = new SessionTrash(h.ctx)
  const workspace = h.registry.addWorkspace('workspace-alpha', h.project, 'Project', [])
  const header = { id: 'session-empty', cwd: h.project }
  const live = h.addLive(header.id, header, { agent: false })
  workspace.members.unshift(header.id)

  const result = await trash.remove(header.id, { title: '' })
  assert.equal(result.trashed, false)
  assert.equal(result.entryId, null)
  assert.equal((await trash.list()).items.length, 0)
  assert.equal(h.sessions.get(header.id), undefined)
  assert.equal(live.session.data.closed, 1)
  assert.equal(workspace.sessionIds.includes(header.id), false)
})

test('purges one entry, empties all, and restores all', async (t) => {
  const h = await harness(t)
  const trash = new SessionTrash(h.ctx)
  const workspace = h.registry.addWorkspace('workspace-alpha', h.project, 'Project', [])
  const one = await h.addSession('session-one', { workspace })
  const two = await h.addSession('session-two', { workspace })
  const three = await h.addSession('session-three', { workspace })
  const first = await trash.remove(one.id, { title: 'One' })
  const second = await trash.remove(two.id, { title: 'Two' })
  const third = await trash.remove(three.id, { title: 'Three' })

  await trash.purge(first.entryId)
  assert.equal(existsSync(join(h.home, 'data', 'dsh-session-trash', first.entryId)), false)
  assert.deepEqual((await trash.list()).items.map(item => item.id).sort(), [second.entryId, third.entryId].sort())

  const restoreAll = await trash.restoreAll()
  assert.equal(restoreAll.restored, 2)
  assert.deepEqual(restoreAll.failures, [])
  assert.equal((await trash.list()).items.length, 0)
  assert.equal(existsSync(two.directory), true)
  assert.equal(existsSync(three.directory), true)

  await trash.remove(two.id, { title: 'Two again' })
  await trash.remove(three.id, { title: 'Three again' })
  const emptied = await trash.empty()
  assert.equal(emptied.deleted, 2)
  assert.deepEqual(emptied.failures, [])
  assert.equal((await trash.list()).items.length, 0)
  assert.equal(existsSync(join(h.home, 'data', 'dsh-session-trash')), true)
})

test('refuses a restore when the original directory exists and leaves the entry intact', async (t) => {
  const h = await harness(t)
  const trash = new SessionTrash(h.ctx)
  const workspace = h.registry.addWorkspace('workspace-alpha', h.project, 'Project', [])
  const session = await h.addSession('session-conflict', { workspace })
  const result = await trash.remove(session.id, { title: 'Conflict' })

  await mkdir(session.directory, { recursive: true })
  await writeFile(join(session.directory, 'other.txt'), 'keep', 'utf8')
  await assert.rejects(
    () => trash.restore(result.entryId),
    error => error instanceof TrashError && error.code === 'restore-conflict' && error.status === 409,
  )
  assert.equal((await trash.list()).items.length, 1)
  assert.equal(existsSync(join(h.home, 'data', 'dsh-session-trash', result.entryId, 'data', 'session-conflict')), true)
  assert.equal(await readFile(join(session.directory, 'other.txt'), 'utf8'), 'keep')

  await rm(session.directory, { recursive: true, force: true })
  await trash.restore(result.entryId)
  assert.equal((await trash.list()).items.length, 0)
  assert.equal(existsSync(join(session.directory, 'session.v4.jsonl.zstd')), true)
})

test('infers the JSONL root from snapshots when the backend config is unavailable', async (t) => {
  const h = await harness(t, { noConfig: true })
  const trash = new SessionTrash(h.ctx)
  const workspace = h.registry.addWorkspace('workspace-alpha', h.project, 'Project', [])
  const session = await h.addSession('session-inferred', { workspace })

  const result = await trash.remove(session.id, { title: 'Inferred root' })
  assert.equal(result.trashed, true)
  assert.equal(existsSync(session.directory), false)
})

test('refuses a non-JSONL persistence location', async (t) => {
  const h = await harness(t, { noConfig: true })
  const trash = new SessionTrash(h.ctx)
  const workspace = h.registry.addWorkspace('workspace-alpha', h.project, 'Project', [])
  const session = await h.addSession('session-sqlite-like', { workspace })
  const originalStat = h.persistence.stat.bind(h.persistence)
  const originalList = h.persistence.list.bind(h.persistence)
  h.persistence.stat = async id => {
    const snapshot = await originalStat(id)
    if (snapshot === undefined) return snapshot
    return { ...snapshot, location: { kind: 'sqlite', path: join(session.directory, 'sessions.sqlite') } }
  }
  h.persistence.list = async () => {
    const snapshots = await originalList()
    return snapshots.map(snapshot => ({
      ...snapshot,
      location: { kind: 'sqlite', path: join(session.directory, 'sessions.sqlite') },
    }))
  }

  await assert.rejects(
    () => trash.remove(session.id, { title: 'Not JSONL' }),
    error => error instanceof TrashError && error.code === 'unsupported-backend' && error.status === 501,
  )
  assert.equal(existsSync(session.directory), true)
  assert.equal((await trash.list()).items.length, 0)
})

test('restoreAll aggregates restore warnings without hiding successful restores', async (t) => {
  const h = await harness(t)
  const trash = new SessionTrash(h.ctx)
  const workspace = h.registry.addWorkspace('workspace-alpha', h.project, 'Project', [])
  const one = await h.addSession('session-one', { workspace })
  const two = await h.addSession('session-two', { workspace })
  await trash.remove(one.id, { title: 'One' })
  await trash.remove(two.id, { title: 'Two' })
  workspace.attachSession = async (id) => {
    if (id === one.id) throw new Error('workspace unavailable in test')
  }

  const result = await trash.restoreAll()
  assert.equal(result.restored, 2)
  assert.deepEqual(result.failures, [])
  assert.ok(result.warnings.some(warning => warning.includes('workspace reattach')))
  assert.equal(existsSync(join(one.directory, 'session.v4.jsonl.zstd')), true)
  assert.equal(existsSync(join(two.directory, 'session.v4.jsonl.zstd')), true)
  assert.equal((await trash.list()).items.length, 0)
})

test('authenticated owner-only routes register under the private prefix', async (t) => {
  const h = await harness(t)
  const registry = h.registry.addWorkspace('workspace-alpha', h.project, 'Project', [])
  const session = await h.addSession('session-routed', { workspace: registry })
  const route = h.route()

  assert.equal(route.kind, 'prefix')
  assert.equal(route.path, ROUTE_PREFIX)
  assert.equal(route.auth, 'required')

  const refused = makeResponse()
  await route.handler(
    makeRequest('POST', `${ROUTE_PREFIX}/delete`, { sessionId: session.id }),
    refused,
    { principal: { kind: 'remote' } },
  )
  assert.equal(refused.status, 403)
  assert.equal(parseBody(refused).code, 'not-owner')
  assert.equal(existsSync(session.directory), true)

  const missing = makeResponse()
  await route.handler(makeRequest('GET', `${ROUTE_PREFIX}/state`), missing, { principal: { kind: 'owner' } })
  assert.equal(missing.status, 200)
  assert.deepEqual(parseBody(missing).items, [])

  const removed = makeResponse()
  await route.handler(
    makeRequest('POST', `${ROUTE_PREFIX}/delete`, { sessionId: session.id, title: 'Routed' }),
    removed,
    { principal: { kind: 'owner' } },
  )
  assert.equal(removed.status, 200)
  const body = parseBody(removed)
  assert.equal(body.ok, true)
  assert.equal(body.trashed, true)
  assert.equal(existsSync(session.directory), false)

  const state = makeResponse()
  await route.handler(makeRequest('GET', `${ROUTE_PREFIX}/state`), state, { principal: { kind: 'owner' } })
  assert.equal(state.status, 200)
  assert.equal(parseBody(state).items.length, 1)

  const restore = makeResponse()
  await route.handler(
    makeRequest('POST', `${ROUTE_PREFIX}/restore`, { id: body.entryId }),
    restore,
    { principal: { kind: 'owner' } },
  )
  assert.equal(restore.status, 200)
  assert.equal(parseBody(restore).ok, true)
  assert.equal(existsSync(session.directory), true)

  const wrongMethod = makeResponse()
  await route.handler(makeRequest('POST', `${ROUTE_PREFIX}/state`, {}), wrongMethod, { principal: { kind: 'owner' } })
  assert.equal(wrongMethod.status, 405)
  assert.equal(parseBody(wrongMethod).ok, false)
})

test('rejects unsafe session paths before moving anything', async (t) => {
  const h = await harness(t)
  const trash = new SessionTrash(h.ctx)
  const workspace = h.registry.addWorkspace('workspace-alpha', h.project, 'Project', [])
  const session = await h.addSession('session-unsafe', { workspace })
  // Redirect the reported artifact outside the configured sessions root.
  await writeFile(join(h.root, 'outside.zstd'), 'outside', 'utf8')
  const originalStat = h.persistence.stat.bind(h.persistence)
  h.persistence.stat = async (id) => {
    const snapshot = await originalStat(id)
    if (id !== session.id || snapshot === undefined) return snapshot
    return { ...snapshot, location: { kind: 'jsonl', path: join(h.root, 'outside.zstd') } }
  }

  await assert.rejects(
    () => trash.remove(session.id, { title: 'Unsafe' }),
    error => error instanceof TrashError && error.code === 'unsafe-session-path' && error.status === 409,
  )
  assert.equal((await trash.list()).items.length, 0)
  assert.equal(existsSync(session.directory), true)
})

test('returns not-found for unknown and malformed requests', async (t) => {
  const h = await harness(t)
  const trash = new SessionTrash(h.ctx)
  await assert.rejects(
    () => trash.remove('session-does-not-exist', { title: 'Nope' }),
    error => error instanceof TrashError && error.code === 'session-not-found' && error.status === 404,
  )
  await assert.rejects(
    () => trash.restore('../../outside'),
    error => error instanceof TrashError && error.code === 'invalid-request' && error.status === 400,
  )
  await assert.rejects(
    () => trash.purge('not-there'),
    error => error instanceof TrashError && error.code === 'entry-not-found' && error.status === 404,
  )
  await assert.rejects(
    () => trash.remove(17, { title: 'Nope' }),
    error => error instanceof TrashError && error.code === 'invalid-request' && error.status === 400,
  )
})
