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
