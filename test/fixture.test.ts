import assert from 'node:assert/strict'
import { test } from 'bun:test'
import { createDriver, type ContextSource, type Identity } from '../src'
import { memoryFixture, runContractTests } from '../src/contract'

test('the suite supports permanent deactivation and gives the fixture fresh inputs', async () => {
  const seen = new WeakSet<object>()
  function fresh(value: object) {
    assert.ok(!seen.has(value), 'fixture input was reused')
    seen.add(value)
    for (const child of Object.values(value)) {
      if (child !== null && typeof child === 'object') fresh(child)
    }
  }
  const cases: Array<() => void | Promise<void>> = []
  runContractTests(createDriver, {
    createFixture() {
      const fixture = memoryFixture()
      const identities = new Map<string, Identity>()
      return {
        ...fixture,
        putIdentity(id, identity) {
          const previous = identities.get(id)
          if (previous) {
            assert.ok(previous.active, 'deactivation is permanent')
            assert.equal(identity.kind, previous.kind)
            assert.notDeepEqual(identity, previous, 'duplicate registration')
          }
          identities.set(id, structuredClone(identity))
          fresh(identity)
          return fixture.putIdentity(id, identity)
        },
        putItem(item) { fresh(item); return fixture.putItem(item) },
        setDelegation(actor, principal, roles) {
          fresh(roles)
          return fixture.setDelegation(actor, principal, roles)
        },
        emit(event) { fresh(event); return fixture.emit(event) },
      }
    },
    register: (_, check) => cases.push(check),
  })
  for (const check of cases) await check()
})

test('the memory fixture waits for delayed delivery in every push case', async () => {
  const checks: Array<() => void | Promise<void>> = []
  runContractTests((source, budget) => {
    const host: ContextSource = Object.create(source)
    host.subscribe = (types, receive) => source.subscribe(types, async event => {
      for (let i = 0; i < 3; i++) await Promise.resolve()
      await receive(event)
    })
    return createDriver(host, budget)
  }, (name, check) => { if (name.startsWith('push ')) checks.push(check) })
  assert.ok(checks.length)
  for (const check of checks) await check()
})

test('the boot boundary case catches a driver that allows one extra byte', async () => {
  const cases = new Map<string, () => void | Promise<void>>()
  runContractTests((source, budget) => createDriver(source, budget + 1),
    (name, check) => cases.set(name, check))
  const check = cases.get('boot respects the last byte of its budget')
  assert.ok(check)
  await assert.rejects(async () => check(), assert.AssertionError)
})
