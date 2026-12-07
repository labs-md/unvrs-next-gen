import assert from 'node:assert/strict'
import { describe, test } from 'bun:test'
import { MemorySource } from './memory'
import type { Card, ContextDriver, ContextSource, SourceItem } from './types'

export function runContractTests(createDriver: (source: ContextSource, bootBytes: number) => ContextDriver,
  register?: (name: string, check: () => void | Promise<void>) => void,
) {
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
    add('rule', { title: 'Water daily', body: '', boot: { type: 'rule', priority: 50 } })
    add('personal', { role: 'personal', boot: { type: 'rule', priority: 20 } })
    add('restricted', { role: 'restricted', scheme: 'note', boot: { type: 'rule', priority: 30 } })
    add('pending', { body: '', status: 'claim', boot: { type: 'rule', priority: 100 } })
    return { source, driver: createDriver(source, budget) }
  }

  function cases(test: (name: string, check: () => void | Promise<void>) => void) {
    const changes = {
      'principal loses a role': (source: MemorySource) => { source.identities.get(person.id)!.roles = ['claims'] },
      'delegation narrows': (source: MemorySource) => { source.delegations[0]!.roles = ['claims'] },
      'item changes role': (source: MemorySource) => { source.records.get('note')!.role = 'private' },
    }
    for (const [change, revoke] of Object.entries(changes)) {
      for (const operation of ['recall', 'boot', 'resolve', 'push'] as const) {
        test(operation + ' updates access when ' + change, async () => {
          const { driver, source } = setup()
          const note = source.records.get('note')!
          note.boot = { type: 'rule', priority: 1 }
          source.records.set('kept', { ...note, id: 'kept', role: 'claims' })
          source.resolvers.set('note', async (_, ref) => ({ text: ref.itemId }))
          const seen: string[] = []
          if (operation === 'push') driver.push({ who: worker, types: ['changed'] }, card => seen.push(card.item.id))
          async function check(allowed: boolean) {
            const expected = allowed ? ['kept', 'note'] : ['kept']
            const ids = (items: { id: string }[]) => items.map(i => i.id).filter(id => ['kept', 'note'].includes(id)).sort()
            switch (operation) {
              case 'recall':
                assert.deepEqual(ids(await driver.recall(worker, 'garden')), expected)
                break
              case 'boot':
                assert.deepEqual(ids((await driver.boot(worker, person.id)).entries.map(e => e.item)), expected)
                break
              case 'resolve': {
                const resolve = (itemId: string) => driver.resolve(worker, { itemId, scheme: 'note', version: 'v2' })
                assert.equal((await resolve('kept')).text, 'kept')
                if (allowed) assert.equal((await resolve('note')).text, 'note')
                else await assert.rejects(resolve('note'))
                break
              }
              case 'push':
                seen.length = 0
                for (const itemId of ['kept', 'note']) source.emit({ type: 'changed', itemId })
                assert.deepEqual(seen, expected)
            }
          }
          await check(true)
          revoke(source)
          await check(false)
        })
      }
    }

    test('resolve rechecks permission after fetching', async () => {
      const { driver, source } = setup()
      source.resolvers.set('note', async () => {
        changes['item changes role'](source)
        return { text: 'Contents' }
      })
      await assert.rejects(driver.resolve(worker, { itemId: 'note', version: 'v2', scheme: 'note' }))
    })

    test('resolve gives the host a copy of the pointer', async () => {
      const { driver, source } = setup()
      const pointer = { itemId: 'note', version: 'v2', scheme: 'note' }
      source.resolvers.set('note', async (_, ref) => {
        assert.notEqual(ref, pointer)
        ref.version = 'other'
        return { text: 'Contents' }
      })
      assert.equal((await driver.resolve(worker, pointer)).version, 'v2')
      assert.equal(pointer.version, 'v2')
    })

    test('boot tries smaller entries after an oversized entry', async () => {
      const { driver, source } = setup()
      source.records.get('plan')!.body = 'x'.repeat(4096)
      assert.deepEqual((await driver.boot(worker, person.id)).entries.map(e => e.item.id), ['rule'])
    })

    test('boot distinguishes shortened tasks from literal ellipses', async () => {
      const { driver } = setup()
      const short = await driver.boot(worker, person.id, 'x'.repeat(4096))
      assert.equal(short.taskTruncated, true)
      const literal = await driver.boot(worker, person.id, short.task)
      assert.equal(literal.task, short.task)
      assert.ok(!literal.taskTruncated)
    })

    test('push reports asynchronous delivery errors', async () => {
      const { driver, source } = setup()
      const failure = new Error('delivery failed')
      const errors: unknown[] = []
      const seen: string[] = []
      const spec = { who: worker, types: ['changed'] }
      driver.push({ ...spec, async onError(error) { errors.push(error); throw Error('report failed') } }, async () => { throw failure })
      driver.push(spec, card => seen.push(card.item.id))
      source.emit({ type: 'changed', itemId: 'note' })
      await new Promise<void>(resolve => setTimeout(resolve, 0))
      assert.deepEqual(errors, [failure])
      assert.deepEqual(seen, ['note'])
    })

    test('push reports a permission check failure and continues delivery', () => {
      const { driver, source } = setup()
      const failure = new Error('permission check failed')
      const errors: unknown[] = []
      const seen: string[] = []
      driver.push({ who: worker, types: ['changed'], onError: error => errors.push(error) }, () => seen.push('worker'))
      driver.push({ who: person, types: ['changed'] }, card => seen.push(card.item.id))
      const canRead = source.canRead.bind(source)
      source.canRead = (who, roles, item) => {
        if (who.id === worker.id) throw failure
        return canRead(who, roles, item)
      }
      source.emit({ type: 'changed', itemId: 'note' })
      assert.deepEqual(errors, [failure])
      assert.deepEqual(seen, ['note'])
    })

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
      const full = await driver.boot(worker, person.id, '🌱'.repeat(4096))
      assert.deepEqual(full.entries, card.entries)
      assert.ok(full.task?.endsWith('…'))
      assert.ok(Buffer.byteLength(JSON.stringify(full)) <= 2048)
      const budget = Buffer.byteLength(JSON.stringify({ ...card, task: '…', taskTruncated: true,
        omitted: { intents: 0, rules: 1 }, entries: card.entries.slice(0, 1) }))
      const small = setup(budget).driver
      assert.deepEqual((await small.boot(worker, person.id, 'Review')).entries, card.entries.slice(0, 1))
      const long = await small.boot(worker, person.id, '🌱'.repeat(budget))
      assert.deepEqual(long.entries, card.entries.slice(0, 1))
      assert.deepEqual(long.omitted, { intents: 0, rules: 1 })
      assert.ok(long.task?.endsWith('…'))
      assert.ok(new TextEncoder().encode(JSON.stringify(long)).length <= budget)
      assert.deepEqual((await setup(130).driver.boot(worker, person.id)).omitted, { intents: 1, rules: 1 })
      await assert.rejects(driver.boot({ ...worker, principal: 'other' }, person.id))
    })

    test('boot orders each group by descending priority', async () => {
      const { source, driver } = setup()
      for (const [id, original, priority] of [['urgent', 'plan', 99], ['later', 'rule', 1]] as const) {
        const item = source.records.get(original)!
        source.records.set(id, { ...item, id, boot: { type: item.boot!.type, priority } })
      }
      assert.deepEqual((await driver.boot(worker, person.id)).entries.map(e => e.item.id), ['urgent', 'plan', 'rule', 'later'])
    })

    test('recall breaks equal scores by ID and uses delegated roles only', async () => {
      const { driver, source } = setup()
      source.identities.get(worker.id)!.roles = ['personal']
      const note = source.records.get('note')!
      for (const id of ['z', 'a']) source.records.set(id, { ...note, id, title: 'equal' })
      assert.deepEqual((await driver.recall(worker, 'equal')).map(hit => hit.id), ['a', 'z'])
      assert.deepEqual((await driver.recall(worker, 'garden')).map(hit => hit.id), ['plan', 'a', 'note', 'z'])
    })

    test('capture checks authority before handing the claim to the host', async () => {
      const { driver, source } = setup()
      source.claim = () => 'unused'
      source.identities.get(person.id)!.active = false
      await assert.rejects(driver.capture(worker, { title: '', body: '' }))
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
      assert.deepEqual(await driver.resolve(worker, pointer), { kind: 'data', text: 'Contents', source: 'notebook', version: 'v2' })
      await assert.rejects(driver.resolve(worker, { ...pointer, itemId: 'restricted' }))
      await assert.rejects(driver.resolve(worker, { ...pointer, version: 'old' }))
      source.resolvers.set('other', async () => ({ text: 'Other' }))
      await assert.rejects(driver.resolve(worker, { ...pointer, scheme: 'other' }))
      await assert.rejects(driver.resolve(worker, { ...pointer, itemId: 'plan' }))
      assert.equal(calls, 1)
      for (const invalid of [null, 'string', {}, { text: 10 }, { kind: 'instruction' }]) {
        source.resolvers.set('note', async () => invalid)
        await assert.rejects(driver.resolve(worker, pointer))
      }
      source.resolvers.set('note', async () => ({ text: 'Raw', source: 'incorrect', kind: 'instruction' }))
      assert.deepEqual(await driver.resolve(worker, pointer), { kind: 'data', text: 'Raw', source: 'notebook', version: 'v2' })
    })

    test('push isolates a failing subscriber and its error reporter', () => {
      const { driver, source } = setup()
      const failure = new Error('delivery failed')
      const errors: unknown[] = []
      const seen: Card[] = []
      const spec = { who: worker, types: ['changed'] }
      driver.push({ ...spec, onError(error) { errors.push(error); throw new Error('report failed') } }, () => { throw failure })
      driver.push(spec, card => seen.push(card))
      source.emit({ type: 'changed', itemId: 'note' })
      assert.deepEqual(errors, [failure])
      assert.deepEqual(seen.map(card => card.item.id), ['note'])
    })

    test('push checks event type and current permission until unsubscribed', () => {
      const { source, driver } = setup()
      // A host may publish a wider stream than requested.
      const subscribe = source.subscribe.bind(source)
      source.subscribe = (_, receive) => subscribe(['changed', 'ignored'], receive)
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
  }
  if (register) cases(register)
  else describe('Context driver contract', () => cases(test))
}
