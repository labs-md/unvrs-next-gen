import { MemorySource } from './memory'
import type { ContextSource, Identity, Resolver, SourceEvent, SourceItem } from './types'

type MaybePromise<T> = T | Promise<T>

export interface ContractFixture {
  source: ContextSource
  putIdentity(id: string, identity: Identity): MaybePromise<void>
  setDelegation(actor: string, principal: string, roles: readonly string[]): MaybePromise<void>
  putItem(item: SourceItem): MaybePromise<void>
  setResolver(scheme: string, resolver: Resolver): MaybePromise<void>
  emit(event: SourceEvent): MaybePromise<void>
  close?(): MaybePromise<void>
}

export type FixtureFactory = () => MaybePromise<ContractFixture>

export function memoryFixture(): ContractFixture {
  const source = new MemorySource('workspace')
  return {
    source,
    putIdentity(id, identity) { source.identities.set(id, identity) },
    setDelegation(actor, principal, roles) {
      const grant = source.delegations.find(d => d.actor === actor && d.principal === principal)
      if (grant) grant.roles = roles
      else source.delegations.push({ actor, principal, roles })
    },
    putItem(item) { source.records.set(item.id, item) },
    setResolver(scheme, resolver) { source.resolvers.set(scheme, resolver) },
    emit(event) { source.emit(event) },
  }
}
