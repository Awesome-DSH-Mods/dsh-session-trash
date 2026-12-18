import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')

test('client bundle registers its five surfaces and both dictionaries', async () => {
  let definition
  globalThis.window = {
    __ModuleLoader__: {
      load(value) {
        definition = value
      },
    },
  }

  const React = {
    Fragment: 'fragment',
    createElement: (...args) => ({ args }),
    useCallback: value => value,
    useEffect() {},
    useRef() {},
    useState(value) { return [value, () => {}] },
    useSyncExternalStore() {},
  }
  const requested = []
  await import(`../client.js?setup=${Date.now()}`)
  delete globalThis.window

  assert.equal(definition.id, 'dsh-session-trash')
  assert.equal(typeof definition.factory, 'function')
  const plugin = definition.factory((name) => {
    requested.push(name)
    if (name === 'react') return React
    throw new Error(`unexpected require(${name})`)
  })
  assert.deepEqual(requested, ['react'])
  assert.equal(typeof plugin.apply, 'function')
  assert.deepEqual(plugin.inject, ['slots', 'locale', 'contextMenus', 'sessions', 'workspaces', 'uiWorkspace'])

  const dictionaries = new Map()
  const registrations = []
  const menuRegistrations = []
  let activeLocale = 'en'
  const locale = {
    subscribe() { return () => {} },
    getSnapshot() { return { active: activeLocale, revision: 1 } },
    register(ns, localeId, dictionary) {
      assert.equal(ns, 'dshSessionTrash')
      dictionaries.set(localeId, dictionary)
      return () => {}
    },
    bind() {
      return (key, params) => {
        const dictionary = dictionaries.get(activeLocale) ?? dictionaries.get('en')
        let text = dictionary?.[key] ?? key
        if (params !== undefined) {
          text = text.replace(/\{(\w+)\}/g, (match, name) => (
            params[name] === undefined ? match : String(params[name])
          ))
        }
        return text
      }
    },
  }
  const context = {
    locale,
    slots: {
      inject(_owner, callback) {
        callback()
        return () => {}
      },
      register(options) {
        registrations.push(options)
        return () => {}
      },
    },
    contextMenus: {
      register(contribution) {
        menuRegistrations.push(contribution)
        return () => {}
      },
    },
    sessions: { refresh: async () => {}, list: { getSnapshot: () => ({ byId: {} }) } },
    workspaces: { list: { getSnapshot: () => ({ items: [] }) } },
    uiWorkspace: { startSession() {} },
    effect(callback) {
      callback()
      return () => {}
    },
  }

  plugin.apply(context)

  assert.deepEqual([...dictionaries.keys()].sort(), ['en', 'zh'])
  assert.deepEqual(Object.keys(dictionaries.get('en')).sort(), Object.keys(dictionaries.get('zh')).sort())
  assert.equal(dictionaries.get('en')['trash.title'], 'Trash')
  assert.notEqual(dictionaries.get('zh')['trash.title'], dictionaries.get('en')['trash.title'])

  const bySlot = (name) => registrations.filter(entry => entry.name === name)
  assert.equal(bySlot('sidebar.workspaces.session.row.action').length, 1)
  assert.equal(bySlot('sidebar.workspaces.session.row.action')[0].id, 'session-trash.delete')
  assert.equal(bySlot('sidebar.workspaces.session.row.action')[0].order, 300)
  assert.equal(bySlot('contextMenu.icon').length, 1)
  assert.equal(bySlot('settings.section').length, 1)
  assert.equal(bySlot('settings.section')[0].id, 'session-trash')
  assert.equal(bySlot('settings.section')[0].order, 30)
  assert.equal(bySlot('settings.section')[0].label(), 'Trash')
  assert.equal(bySlot('settings.section.icon').length, 1)
  assert.equal(bySlot('settings.section.icon')[0].id, 'session-trash')
  assert.equal(bySlot('shell.overlay').length, 1)
  assert.equal(bySlot('shell.overlay')[0].id, 'session-trash.confirm')

  assert.equal(menuRegistrations.length, 1)
  const contribution = menuRegistrations[0]
  assert.equal(contribution.target, 'session')
  assert.equal(contribution.order, 700)
  assert.equal(typeof contribution.resolve, 'function')
  const actions = contribution.resolve({ sessionId: 'session-1', displayTitle: 'Example' })
  assert.equal(actions.length, 1)
  assert.equal(actions[0].label, 'Delete session')
  assert.equal(actions[0].icon.key, bySlot('contextMenu.icon')[0].key)
  assert.equal(actions[0].danger, true)
  assert.equal(actions[0].afterContent, true)
  assert.equal(actions[0].separatorBefore, true)
  assert.equal(typeof actions[0].run, 'function')
})

test('every static dictionary key used by the client exists in English and Chinese', () => {
  const keys = new Set()
  for (const match of source.matchAll(/(?<![A-Za-z0-9_$])(?:translate|t)\('([A-Za-z0-9_.-]+)'/g)) keys.add(match[1])
  assert.ok(keys.size > 40)
  for (const key of keys) {
    assert.ok(source.includes(`'${key}':`), `missing dictionary key ${key}`)
  }
})

test('the Session menu operation captures the workspace and surfaces restore warnings', async () => {
  let definition
  const previousWindow = globalThis.window
  globalThis.window = {
    __ModuleLoader__: {
      load(value) {
        definition = value
      },
    },
  }
  const React = {
    Fragment: 'fragment',
    createElement: (...args) => ({ args }),
    useCallback: value => value,
    useEffect() {},
    useRef() {},
    useState(value) { return [value, () => {}] },
    useSyncExternalStore() {},
  }
  const previousFetch = globalThis.fetch
  const calls = []
  try {
    await import(`../client.js?operations=${Date.now()}`)
    const plugin = definition.factory((name) => {
      if (name === 'react') return React
      throw new Error(`unexpected require(${name})`)
    })

    const dictionaries = new Map()
    const menuRegistrations = []
    const notifications = []
    const startedSessions = []
    let refreshes = 0
    const sessionId = 'session-current'
    globalThis.fetch = async (url, init) => {
      calls.push({ url: String(url), init })
      if (String(url) === '/__dsh-session-trash/delete') {
        return new Response(JSON.stringify({
          ok: true,
          entryId: 'entry-1',
          trashed: true,
          sessionIds: [sessionId, 'session-child'],
          warnings: ['a cleanup warning'],
        }), { status: 200 })
      }
      if (String(url) === '/__dsh-session-trash/restore') {
        return new Response(JSON.stringify({
          ok: true,
          sessionIds: [sessionId, 'session-child'],
          warnings: ['a workspace warning'],
        }), { status: 200 })
      }
      throw new Error(`unexpected request ${String(url)}`)
    }

    const locale = {
      subscribe() { return () => {} },
      getSnapshot() { return { active: 'en', revision: 1 } },
      register(ns, localeId, dictionary) {
        assert.equal(ns, 'dshSessionTrash')
        dictionaries.set(localeId, dictionary)
        return () => {}
      },
      bind() {
        return (key, params) => {
          const dictionary = dictionaries.get('en')
          let text = dictionary?.[key] ?? key
          if (params !== undefined) {
            text = text.replace(/\{(\w+)\}/g, (match, name) => (
              params[name] === undefined ? match : String(params[name])
            ))
          }
          return text
        }
      },
    }
    const context = {
      locale,
      slots: {
        inject(_owner, callback) {
          callback()
          return () => {}
        },
        register() { return () => {} },
      },
      contextMenus: {
        register(contribution) {
          menuRegistrations.push(contribution)
          return () => {}
        },
        notify(text, success, action) {
          notifications.push({ text, success, action })
        },
      },
      sessions: {
        refresh: async () => { refreshes += 1 },
        list: {
          getSnapshot: () => ({
            byId: {
              [sessionId]: { id: sessionId, retainedBy: { mainView: 0 } },
              'session-side-open': {
                id: 'session-side-open',
                origin: 'side',
                parentId: sessionId,
                retainedBy: { mainView: 1 },
              },
            },
          }),
        },
      },
      workspaces: {
        list: {
          getSnapshot: () => ({
            items: [{ workspaceId: 'workspace-current', sessionIds: [sessionId] }],
          }),
        },
      },
      uiWorkspace: {
        startSession(workspaceId) {
          startedSessions.push(workspaceId)
        },
      },
      effect(callback) {
        callback()
        return () => {}
      },
    }

    plugin.apply(context)
    const [action] = menuRegistrations[0].resolve({ sessionId, displayTitle: 'Current Session' })
    await action.run()

    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, '/__dsh-session-trash/delete')
    assert.equal(calls[0].init.method, 'POST')
    assert.equal(JSON.parse(calls[0].init.body).sessionId, sessionId)
    assert.equal(refreshes, 1)
    assert.deepEqual(startedSessions, ['workspace-current'])
    assert.equal(notifications.length, 1)
    assert.equal(
      notifications[0].text,
      dictionaries.get('en')['toast.movedFamilyWarnings'].replace('{count}', '2'),
    )
    assert.equal(notifications[0].action.label, dictionaries.get('en')['toast.restore'])

    await notifications[0].action.run()
    assert.equal(calls.length, 2)
    assert.equal(calls[1].url, '/__dsh-session-trash/restore')
    assert.deepEqual(JSON.parse(calls[1].init.body), { id: 'entry-1' })
    assert.equal(refreshes, 2)
    assert.equal(notifications.length, 2)
    assert.equal(notifications[1].text, dictionaries.get('en')['toast.restoredWithWarnings'])
    assert.equal(notifications[1].success, false)
  } finally {
    globalThis.fetch = previousFetch
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
})
