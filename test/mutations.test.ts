import assert from 'node:assert/strict'
import { test } from 'bun:test'
import { createDriver, type ContextDriver, type ContextSource, type Item } from '../src'
import { runContractTests } from '../src/contract'

// Each test double changes one observable result in the synthetic contract fixture.
const sample: Item = {
  id: 'fixture', title: '', body: '', author: 'editor', status: 'accepted',
  kind: 'data', source: 'notebook', version: 'v2',
}
const content = { kind: 'data' as const, text: '', source: 'notebook', version: 'v2' }
type Mutation = (driver: ContextDriver, source: ContextSource) => Partial<ContextDriver>
const mutations: Record<string, Mutation> = {
  'resolve ignores scheme': driver => ({
    resolve: (who, pointer) => pointer.scheme === 'other' ? Promise.resolve(content) : driver.resolve(who, pointer),
  }),
  'resolve ignores version': driver => ({
    resolve: (who, pointer) => pointer.version === 'old' ? Promise.resolve(content) : driver.resolve(who, pointer),
  }),
  'resolve ignores item access': driver => ({
    resolve: (who, pointer) => pointer.itemId === 'restricted' ? Promise.resolve(content) : driver.resolve(who, pointer),
  }),
  'boot includes a claim as accepted': driver => ({
    async boot(...args) {
      const card = await driver.boot(...args)
      card.entries.push({ type: 'rule', item: { ...sample, id: 'pending' } })
      return card
    },
  }),
  'boot stops at the first oversized intent': driver => ({
    async boot(...args) {
      const card = await driver.boot(...args)
      if (card.omitted.intents) card.entries = card.entries.filter(entry => entry.type === 'intent')
      return card
    },
  }),
  'resolve passes the caller pointer to the host': (driver, source) => ({
    async resolve(who, pointer) {
      const original = source.resolvers.get(pointer.scheme)
      if (original) {
        const resolvers = new Map(source.resolvers)
        resolvers.set(pointer.scheme, actor => original(actor, pointer))
        const host: ContextSource = Object.create(source)
        return createDriver(Object.assign(host, { resolvers })).resolve(who, pointer)
      }
      return driver.resolve(who, pointer)
    },
  }),
  'boot omits intents': driver => ({
    async boot(...args) {
      const card = await driver.boot(...args)
      card.entries = card.entries.filter(entry => entry.type !== 'intent')
      return card
    },
  }),
  'boot accepts a mismatched principal': driver => ({
    boot: (who, principal, task) => driver.boot({ id: who.id }, principal, task),
  }),
  'capture accepts an inactive actor': (driver, source) => ({
    capture: (who, claim) => source.authorize(who) ? driver.capture(who, claim) : Promise.resolve('fixture'),
  }),
  'capture promotes a claim': driver => ({
    async recall(...args) {
      return (await driver.recall(...args)).map(item => ({ ...item, status: 'accepted' }))
    },
  }),
  'recall ignores item access': driver => ({
    async recall(...args) {
      return [...await driver.recall(...args), { ...sample, id: 'restricted' }]
    },
  }),
  'recall reverses equal scores': driver => ({
    async recall(who, query, limit) {
      const hits = await driver.recall(who, query, limit)
      return query === 'equal' ? hits.reverse() : hits
    },
  }),
  'recall ignores the limit': driver => ({
    recall: (who, query) => driver.recall(who, query),
  }),
  'push ignores event types': driver => ({
    push: (spec, deliver) => driver.push({ ...spec, types: [...spec.types, 'ignored'] }, deliver),
  }),
  'push skips item access at delivery': (driver, source) => ({
    push(spec, deliver) {
      const stop = driver.push(spec, deliver)
      const extra = source.subscribe(spec.types, event => {
        if (event.itemId === 'restricted') deliver({ type: event.type, item: sample })
      })
      return () => { stop(); extra() }
    },
  }),
  'push caches access at subscription': (driver, source) => ({
    push(spec, deliver) {
      const stop = driver.push(spec, deliver)
      const extra = source.subscribe(spec.types, event => {
        if (!source.authorize(spec.who)) deliver({ type: event.type, item: sample })
      })
      return () => { stop(); extra() }
    },
  }),
}

for (const operation of ['recall', 'boot', 'push', 'resolve'] as const) {
  for (const cache of ['roles', 'visibility'] as const) {
    test(operation + ' contract rejects cached ' + cache, async () => {
      const cases = new Map<string, () => void | Promise<void>>()
      runContractTests((source, budget) => {
        const cached: ContextSource = Object.create(source)
        const rolesByActor = new Map<string, readonly string[]>()
        const visibility = new Map<string, boolean>()
        cached.authorize = who => {
          const roles = source.authorize(who)
          if (!roles || cache !== 'roles') return roles
          const key = JSON.stringify([who.id, who.principal])
          if (!rolesByActor.has(key)) rolesByActor.set(key, [...roles])
          return rolesByActor.get(key)
        }
        cached.canRead = (who, roles, item) => {
          if (cache !== 'visibility') return source.canRead(who, roles, item)
          const key = JSON.stringify([who.id, who.principal, item.id])
          if (!visibility.has(key)) visibility.set(key, source.canRead(who, roles, item))
          return visibility.get(key)!
        }
        return { ...createDriver(source, budget), [operation]: createDriver(cached, budget)[operation] }
      }, (name, check) => cases.set(name, check))
      const changes = cache === 'roles' ? ['principal loses a role', 'delegation narrows'] : ['item changes role']
      for (const change of changes) {
        const check = cases.get(operation + ' updates access when ' + change)
        assert.ok(check)
        await assert.rejects(async () => check(), assert.AssertionError)
      }
    })
  }
}

for (const [name, mutate] of Object.entries(mutations)) {
  test('contract rejects a driver when ' + name, async () => {
    const checks: Array<() => void | Promise<void>> = []
    runContractTests((source, budget) => {
      const driver = createDriver(source, budget)
      return { ...driver, ...mutate(driver, source) }
    }, (_, check) => checks.push(check))
    const results = await Promise.allSettled(checks.map(check => Promise.resolve().then(check)))
    assert.ok(results.some(result => result.status === 'rejected' && result.reason instanceof assert.AssertionError))
  })
}

// Simulate a driver that loses authorization errors during event delivery.
test('push contract rejects a driver that drops authorization errors', async () => {
  const cases = new Map<string, () => void | Promise<void>>()
  runContractTests((source, budget) => {
    const host: ContextSource = Object.create(source)
    host.authorize = who => {
      try { return source.authorize(who) } catch { return undefined }
    }
    return createDriver(host, budget)
  }, (name, check) => cases.set(name, check))
  const check = cases.get('push reports a delivery failure from authorize')
  assert.ok(check)
  await assert.rejects(async () => check(), assert.AssertionError)
})
