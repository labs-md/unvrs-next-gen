import { MemorySource } from './memory'
import type { ContextSource, Identity, Resolver, SourceEvent, SourceItem } from './types'

type MaybePromise<T> = T | Promise<T>

/**
 * An empty, isolated store for the logical space `workspace`.
 * Each write must be visible through the source when the operation completes.
 * The suite supplies fresh input data for each write and event.
 */
export interface ContractFixture {
  source: ContextSource
  /** Register each ID once, then update roles or deactivate it permanently. */
  putIdentity(id: string, identity: Identity): MaybePromise<void>
  /** Replace the role cap for this actor and principal. */
  setDelegation(actor: string, principal: string, roles: readonly string[]): MaybePromise<void>
  /** Insert or replace the current record with this ID. */
  putItem(item: SourceItem): MaybePromise<void>
  /** Replace the handler for this scheme. */
  setResolver(scheme: string, resolver: Resolver): MaybePromise<void>
  /** Publish the event and wait for every subscriber's delivery to finish. */
  emit(event: SourceEvent): MaybePromise<void>
  /** Release this store after its case, including when setup or the case fails. */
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
    emit(event) { return source.emit(event) },
  }
}
