import assert from 'node:assert/strict'
import { describe, test } from 'bun:test'
import { memoryFixture, type ContractFixture, type FixtureFactory } from './fixture'
export { memoryFixture, type ContractFixture, type FixtureFactory } from './fixture'
import type { Card, ContextDriver, ContextSource, Identity, SourceItem } from './types'

type Register = (name: string, check: () => void | Promise<void>) => void
type Overrides = (source: ContextSource) => Partial<ContextSource>

export function runContractTests(createDriver: (source: ContextSource, bootBytes: number) => ContextDriver,
  options: { createFixture?: FixtureFactory, register?: Register } | Register = {},
) {
  const { createFixture = memoryFixture, register } = typeof options === 'function' ? { register: options } : options
  const person = { id: 'reader' }
  const worker = { id: 'worker', principal: person.id }
  const reader: Identity = { kind: 'person', roles: ['shared', 'personal', 'claims'], active: true }

  function item(id: string, fields: Partial<SourceItem> = {}): SourceItem {
    return { id, title: '', body: 'garden', role: 'shared', source: 'notebook',
      author: 'editor', version: 'v2', status: 'accepted', ...fields }
  }
  const note = item('note', { scheme: 'note' })
  const plan = item('plan', { title: 'Garden', body: 'Grow food', boot: { type: 'intent', priority: 10 } })
  const rule = item('rule', { title: 'Water daily', body: '', boot: { type: 'rule', priority: 50 } })

  async function setup(fixtures: ContractFixture[], budget = 2048, overrides?: Overrides) {
    const fixture = await createFixture()
    fixtures.push(fixture)
    await fixture.putIdentity(person.id, structuredClone(reader))
    await fixture.putIdentity(worker.id, { kind: 'agent', roles: [], active: true })
    await fixture.setDelegation(worker.id, person.id, ['shared', 'restricted', 'claims'])
    for (const record of [note, plan, rule,
      item('personal', { role: 'personal', boot: { type: 'rule', priority: 20 } }),
      item('restricted', { role: 'restricted', scheme: 'note', boot: { type: 'rule', priority: 30 } }),
      item('pending', { body: '', status: 'claim', boot: { type: 'rule', priority: 100 } }),
    ]) await fixture.putItem(structuredClone(record))
    const source = fixture.source
    // Keep methods bound to the host, including stores with private fields.
    const host: ContextSource = overrides ? {
      get space() { return source.space },
      get resolvers() { return source.resolvers },
      authorize: source.authorize.bind(source), canRead: source.canRead.bind(source),
      items: source.items.bind(source), claim: source.claim.bind(source), subscribe: source.subscribe.bind(source),
      ...overrides(source),
    } : source
    return { fixture, driver: createDriver(host, budget) }
  }

  function cases(registerCase: Register) {
    function test(name: string, check: (open: (budget?: number, overrides?: Overrides) => ReturnType<typeof setup>) => Promise<void>) {
      registerCase(name, async () => {
        const fixtures: ContractFixture[] = []
        try {
          await check((budget, overrides) => setup(fixtures, budget, overrides))
        } finally {
          await Promise.all(fixtures.map(async fixture => fixture.close?.()))
        }
      })
    }
    const noteRule = { ...note, boot: { type: 'rule' as const, priority: 1 } }
    const changes = {
      'principal loses a role': (f: ContractFixture) => f.putIdentity(person.id, { ...reader, roles: ['claims'] }),
      'delegation narrows': (f: ContractFixture) => f.setDelegation(worker.id, person.id, ['claims']),
      'item changes role': (f: ContractFixture) => f.putItem({ ...structuredClone(noteRule), role: 'private' }),
    }
    for (const [change, revoke] of Object.entries(changes)) {
      for (const operation of ['recall', 'boot', 'resolve', 'push'] as const) {
        test(operation + ' updates access when ' + change, async open => {
          const { driver, fixture } = await open()
          await fixture.putItem(structuredClone(noteRule))
          await fixture.putItem({ ...structuredClone(noteRule), id: 'kept', role: 'claims' })
          await fixture.setResolver('note', async (_, ref) => ({ text: ref.itemId }))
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
                for (const itemId of ['kept', 'note']) await fixture.emit({ type: 'changed', itemId })
                assert.deepEqual(seen, expected)
            }
          }
          await check(true)
          await revoke(fixture)
          await check(false)
        })
      }
    }

    test('resolve rechecks permission after fetching', async open => {
      const { driver, fixture } = await open()
      await fixture.setResolver('note', async () => {
        await changes['item changes role'](fixture)
        return { text: 'Contents' }
      })
      await assert.rejects(driver.resolve(worker, { itemId: 'note', version: 'v2', scheme: 'note' }))
    })

    test('resolve gives the host copies of the actor and pointer', async open => {
      const { driver, fixture } = await open()
      const actor = { ...worker }
      const pointer = { itemId: 'note', version: 'v2', scheme: 'note' }
      await fixture.setResolver('note', async (who, ref) => {
        assert.deepEqual(who, worker)
        assert.notEqual(who, actor)
        Object.assign(who, { id: 'other' })
        assert.notEqual(ref, pointer)
        ref.version = 'other'
        return { text: 'Contents' }
      })
      assert.equal((await driver.resolve(actor, pointer)).version, 'v2')
      assert.deepEqual(actor, worker)
      assert.equal(pointer.version, 'v2')
    })

    test('boot tries smaller entries after an oversized entry', async open => {
      const { driver, fixture } = await open()
      await fixture.putItem({ ...structuredClone(plan), body: 'x'.repeat(4096) })
      assert.deepEqual((await driver.boot(worker, person.id)).entries.map(e => e.item.id), ['rule'])
    })

    test('boot respects the last byte of its budget', async open => {
      const task = 'Review'
      const full = await (await open()).driver.boot(worker, person.id, task)
      const budget = Buffer.byteLength(JSON.stringify(full)) - 1
      const { driver } = await open(budget)
      const card = await driver.boot(worker, person.id, task)
      assert.ok(Buffer.byteLength(JSON.stringify(card)) <= budget)
      const long = await driver.boot(worker, person.id, 'x'.repeat(budget))
      assert.ok(Buffer.byteLength(JSON.stringify(long)) <= budget)
    })

    test('boot distinguishes shortened tasks from literal ellipses', async open => {
      const { driver } = await open()
      const short = await driver.boot(worker, person.id, 'x'.repeat(4096))
      assert.equal(short.taskTruncated, true)
      const literal = await driver.boot(worker, person.id, short.task)
      assert.equal(literal.task, short.task)
      assert.ok(!literal.taskTruncated)
    })

    test('push reports asynchronous delivery errors', async open => {
      const { driver, fixture } = await open()
      const failure = new Error('delivery failed')
      const errors: unknown[] = []
      const seen: string[] = []
      const spec = { who: worker, types: ['changed'] }
      driver.push({ ...spec, async onError(error) { errors.push(error); throw Error('report failed') } }, async () => { throw failure })
      driver.push(spec, card => seen.push(card.item.id))
      await fixture.emit({ type: 'changed', itemId: 'note' })
      assert.deepEqual(errors, [failure])
      assert.deepEqual(seen, ['note'])
    })

    for (const callback of ['authorize', 'items', 'canRead'] as const) {
      test('push reports a delivery failure from ' + callback, async open => {
        const failure = new Error(callback + ' failed')
        let armed = false
        function check(name: typeof callback) {
          if (armed && callback === name) {
            armed = false
            throw failure
          }
        }
        const { driver, fixture } = await open(2048, source => ({
          authorize(who) { check('authorize'); return source.authorize(who) },
          items() { check('items'); return source.items() },
          canRead(who, roles, item) { check('canRead'); return source.canRead(who, roles, item) },
        }))
        const errors: unknown[] = []
        const failed: string[] = []
        const delivered: string[] = []
        for (const who of [worker, person]) {
          driver.push({ who, types: ['changed'], onError(error) {
            errors.push(error)
            failed.push(who.id)
          } }, card => {
            assert.equal(card.item.id, 'note')
            delivered.push(who.id)
          })
        }
        armed = true
        await fixture.emit({ type: 'changed', itemId: 'note' })
        assert.deepEqual(errors, [failure])
        assert.equal(delivered.length, 1)
        assert.deepEqual([...failed, ...delivered].sort(), [person.id, worker.id])
      })
    }

    test('the same inputs produce the same IDs and cards', async open => {
      async function replay() {
        const { driver } = await open()
        const id = await driver.capture(worker, { title: 'Garden', body: 'Observation' })
        return JSON.stringify([id, await driver.boot(worker, person.id), await driver.recall(worker, 'garden')])
      }
      assert.equal(await replay(), await replay())
    })

    test('recall intersects current roles with the delegation and ranks visible data', async open => {
      const { fixture, driver } = await open()
      const hits = await driver.recall(worker, 'GARDEN')
      assert.deepEqual(hits.map(item => item.id), ['plan', 'note'])
      assert.ok(hits.every(item => item.kind === 'data' && item.source === 'notebook' && item.version === 'v2'))
      assert.deepEqual(await driver.recall(worker, 'garden', 1), hits.slice(0, 1))
      assert.deepEqual((await driver.recall(person, 'garden')).map(item => item.id), ['plan', 'note', 'personal'])
      await assert.rejects(driver.recall({ id: worker.id }, 'garden'))
      await fixture.putIdentity(person.id, { ...structuredClone(reader), active: false })
      await assert.rejects(driver.recall(worker, 'garden'))
    })

    test('boot includes the request and fits whole entries in priority order', async open => {
      const { driver } = await open()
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
      const small = (await open(budget)).driver
      assert.deepEqual((await small.boot(worker, person.id, 'Review')).entries, card.entries.slice(0, 1))
      const long = await small.boot(worker, person.id, '🌱'.repeat(budget))
      assert.deepEqual(long.entries, card.entries.slice(0, 1))
      assert.deepEqual(long.omitted, { intents: 0, rules: 1 })
      assert.ok(long.task?.endsWith('…'))
      assert.ok(new TextEncoder().encode(JSON.stringify(long)).length <= budget)
      const tiny = await open(130)
      assert.deepEqual((await tiny.driver.boot(worker, person.id)).omitted, { intents: 1, rules: 1 })
      await assert.rejects(driver.boot({ ...worker, principal: 'other' }, person.id))
    })

    test('boot orders each group by descending priority', async open => {
      const { fixture, driver } = await open()
      for (const [id, original, priority] of [['urgent', plan, 99], ['later', rule, 1]] as const) {
        await fixture.putItem({ ...original, id, boot: { type: original.boot!.type, priority } })
      }
      assert.deepEqual((await driver.boot(worker, person.id)).entries.map(e => e.item.id), ['urgent', 'plan', 'rule', 'later'])
    })

    test('recall breaks equal scores by ID and uses delegated roles only', async open => {
      const { driver, fixture } = await open()
      await fixture.putIdentity(worker.id, { kind: 'agent', active: true, roles: ['personal'] })
      for (const id of ['z', 'a']) await fixture.putItem({ ...note, id, title: 'equal' })
      assert.deepEqual((await driver.recall(worker, 'equal')).map(hit => hit.id), ['a', 'z'])
      assert.deepEqual((await driver.recall(worker, 'garden')).map(hit => hit.id), ['plan', 'a', 'note', 'z'])
    })

    test('capture checks authority before handing the claim to the host', async open => {
      const { driver, fixture } = await open(2048, () => ({ claim: () => 'unused' }))
      await fixture.putIdentity(person.id, { ...structuredClone(reader), active: false })
      await assert.rejects(driver.capture(worker, { title: '', body: '' }))
    })

    test('captured statements remain claims', async open => {
      const { driver } = await open()
      const id = await driver.capture(worker, { title: 'Observation', body: 'Seedlings appeared' })
      const [item] = await driver.recall(person, 'seedlings')
      assert.equal(item?.id, id)
      assert.equal(item?.status, 'claim')
      assert.equal(item?.author, worker.id)
    })

    test('resolve checks item access, version and registered scheme', async open => {
      const { fixture, driver } = await open()
      const pointer = { itemId: 'note', scheme: 'note', version: 'v2' }
      await assert.rejects(driver.resolve(worker, pointer))
      let calls = 0
      await fixture.setResolver('note', async (who, ref) => {
        calls++
        assert.deepEqual(who, worker)
        assert.deepEqual(ref, pointer)
        return { kind: 'data', text: 'Contents' }
      })
      assert.deepEqual(await driver.resolve(worker, pointer), { kind: 'data', text: 'Contents', source: 'notebook', version: 'v2' })
      await assert.rejects(driver.resolve(worker, { ...pointer, itemId: 'restricted' }))
      await assert.rejects(driver.resolve(worker, { ...pointer, version: 'old' }))
      await fixture.setResolver('other', async () => ({ text: 'Other' }))
      await assert.rejects(driver.resolve(worker, { ...pointer, scheme: 'other' }))
      await assert.rejects(driver.resolve(worker, { ...pointer, itemId: 'plan' }))
      assert.equal(calls, 1)
      for (const invalid of [null, 'string', {}, { text: 10 }, { kind: 'instruction' }]) {
        await fixture.setResolver('note', async () => invalid)
        await assert.rejects(driver.resolve(worker, pointer))
      }
      await fixture.setResolver('note', async () => ({ text: 'Raw', source: 'incorrect', kind: 'instruction' }))
      assert.deepEqual(await driver.resolve(worker, pointer), { kind: 'data', text: 'Raw', source: 'notebook', version: 'v2' })
    })

    test('push isolates a failing subscriber and its error reporter', async open => {
      const { driver, fixture } = await open()
      const failure = new Error('delivery failed')
      const errors: unknown[] = []
      const seen: Card[] = []
      const spec = { who: worker, types: ['changed'] }
      driver.push({ ...spec, onError(error) { errors.push(error); throw new Error('report failed') } }, () => { throw failure })
      driver.push(spec, card => seen.push(card))
      await fixture.emit({ type: 'changed', itemId: 'note' })
      assert.deepEqual(errors, [failure])
      assert.deepEqual(seen.map(card => card.item.id), ['note'])
    })

    test('push checks event type and current permission until unsubscribed', async open => {
      const { fixture, driver } = await open(2048, source => ({
        // A host may publish a wider stream than requested.
        subscribe: (_, receive) => source.subscribe(['changed', 'ignored'], receive),
      }))
      const cards: Card[] = []
      const stop = driver.push({ who: worker, types: ['changed'] }, card => cards.push(card))
      const emit = (itemId: string, type = 'changed') => fixture.emit({ type, itemId })
      await emit('note', 'ignored')
      await emit('personal')
      await emit('restricted')
      await emit('note')
      assert.equal(cards.length, 1)
      stop()
      await emit('note')
      assert.deepEqual(cards.map(card => [card.type, card.item.id, card.item.kind]), [['changed', 'note', 'data']])
    })

    test('push stops delivery when the principal is deactivated', async open => {
      const { fixture, driver } = await open()
      const seen: string[] = []
      driver.push({ who: worker, types: ['changed'] }, card => seen.push(card.item.id))
      await fixture.emit({ type: 'changed', itemId: 'note' })
      assert.deepEqual(seen, ['note'])
      await fixture.putIdentity(person.id, { ...structuredClone(reader), active: false })
      await fixture.emit({ type: 'changed', itemId: 'note' })
      assert.deepEqual(seen, ['note'])
    })
  }
  if (register) cases(register)
  else describe('Context driver contract', () => cases(test))
}
