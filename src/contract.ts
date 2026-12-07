import assert from 'node:assert/strict'
import { describe, test } from 'bun:test'
import { MemorySource } from './memory'
import type { Card, ContextDriver, ContextSource, SourceItem } from './types'

export function runContractTests(createDriver: (source: ContextSource, bootBytes: number) => ContextDriver) {
  const person = { id: 'reader' }
  const worker = { id: 'worker', principal: person.id }
  function setup(budget = 2048) {
    const source = new MemorySource('workspace')
    source.identities.set(person.id, { kind: 'person', roles: ['shared', 'personal', 'claims'], active: true })
    source.identities.set(worker.id, { kind: 'agent', roles: [], active: true })
    source.delegations.push({ actor: worker.id, principal: person.id, roles: ['shared', 'restricted', 'claims'] })

    function add(id: string, fields: Partial<SourceItem>) {
      source.records.set(id, {
        id, title: '', body: 'garden', role: 'shared', source: 'notebook',
        author: 'editor', version: 'v2', status: 'accepted', ...fields,
      })
    }
    add('note', { scheme: 'note' })
    add('plan', { title: 'Garden', body: 'Grow food', boot: { type: 'intent', priority: 10 } })
    add('rule', { title: 'Water daily', body: '', boot: { type: 'rule', priority: 5 } })
    add('personal', { role: 'personal', boot: { type: 'rule', priority: 20 } })
    add('restricted', { role: 'restricted', scheme: 'note', boot: { type: 'rule', priority: 30 } })
    return { source, driver: createDriver(source, budget) }
  }

  describe('Context driver contract', () => {
    test('the same inputs produce the same IDs and cards', async () => {
      async function replay() {
        const { driver } = setup()
        const id = await driver.capture(worker, { title: 'Garden', body: 'Observation' })
        return JSON.stringify([id, await driver.boot(worker, person.id), await driver.recall(worker, 'garden')])
      }
      assert.equal(await replay(), await replay())
    })

    test('recall intersects current roles with the delegation and ranks visible data', async () => {
      const { source, driver } = setup()
      const hits = await driver.recall(worker, 'GARDEN')
      assert.deepEqual(hits.map(item => item.id), ['plan', 'note'])
      assert.ok(hits.every(item => item.kind === 'data' && item.source === 'notebook' && item.version === 'v2'))
      assert.deepEqual(await driver.recall(worker, 'garden', 1), hits.slice(0, 1))
      assert.deepEqual((await driver.recall(person, 'garden')).map(item => item.id), ['plan', 'note', 'personal'])
      await assert.rejects(driver.recall({ id: worker.id }, 'garden'))
      source.identities.get(person.id)!.active = false
      await assert.rejects(driver.recall(worker, 'garden'))
    })

    test('boot includes the request and fits whole entries in priority order', async () => {
      const { driver } = setup()
      const card = await driver.boot(worker, person.id, 'Review')
      assert.deepEqual([card.who, card.principal, card.space, card.task], ['worker', 'reader', 'workspace', 'Review'])
      assert.deepEqual(card.entries.map(e => [e.type, e.item.title, e.item.body]), [
        ['intent', 'Garden', 'Grow food'], ['rule', 'Water daily', ''],
      ])
      const budget = new TextEncoder().encode(JSON.stringify({ ...card, entries: card.entries.slice(0, 1) })).length
      const small = setup(budget).driver
      assert.deepEqual((await small.boot(worker, person.id, 'Review')).entries, card.entries.slice(0, 1))
      const long = await small.boot(worker, person.id, '🌱'.repeat(budget))
      assert.ok(new TextEncoder().encode(JSON.stringify(long)).length <= budget)
      await assert.rejects(driver.boot(worker, 'other'))
    })

    test('captured statements remain claims', async () => {
      const { driver } = setup()
      const id = await driver.capture(worker, { title: 'Observation', body: 'Seedlings appeared' })
      const [item] = await driver.recall(person, 'seedlings')
      assert.equal(item?.id, id)
      assert.equal(item?.status, 'claim')
      assert.equal(item?.author, worker.id)
    })

    test('resolve checks item access, version and registered scheme', async () => {
      const { source, driver } = setup()
      const pointer = { itemId: 'note', scheme: 'note', version: 'v2' }
      await assert.rejects(driver.resolve(worker, pointer))
      let calls = 0
      source.resolvers.set('note', async (who, ref) => {
        calls++
        assert.deepEqual(who, worker)
        assert.deepEqual(ref, pointer)
        return { kind: 'data', text: 'Contents' }
      })
      assert.deepEqual(await driver.resolve(worker, pointer), { kind: 'data', text: 'Contents' })
      await assert.rejects(driver.resolve(worker, { ...pointer, itemId: 'restricted' }))
      await assert.rejects(driver.resolve(worker, { ...pointer, version: 'old' }))
      assert.equal(calls, 1)
    })

    test('push checks event type and current permission until unsubscribed', () => {
      const { source, driver } = setup()
      const cards: Card[] = []
      const stop = driver.push({ who: worker, types: ['changed'] }, card => cards.push(card))
      const emit = (itemId: string, type = 'changed') => source.emit({ type, itemId })
      emit('note', 'ignored')
      emit('personal')
      emit('restricted')
      emit('note')
      source.identities.get(person.id)!.active = false
      emit('note')
      stop()
      source.identities.get(person.id)!.active = true
      emit('note')
      assert.deepEqual(cards.map(card => [card.type, card.item.id, card.item.kind]), [['changed', 'note', 'data']])
    })
  })
}
