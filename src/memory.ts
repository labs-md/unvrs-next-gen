import type { Actor, Claim, ContextSource, Identity, Resolver, SourceEvent, SourceItem } from './types'

interface Delegation {
  actor: string
  principal: string
  roles: readonly string[]
}

export class MemorySource implements ContextSource {
  readonly identities = new Map<string, Identity>()
  readonly delegations: Delegation[] = []
  readonly records = new Map<string, SourceItem>()
  readonly resolvers = new Map<string, Resolver>()
  private readonly listeners = new Set<(event: SourceEvent) => void | Promise<void>>()
  private nextClaim = 1
  private readonly claimOwners = new Map<string, string>()

  constructor(readonly space: string) {}

  authorize(who: Actor): readonly string[] | undefined {
    const actor = this.identities.get(who.id)
    if (!actor?.active) return
    if (actor.kind === 'person') {
      if (who.principal == null || who.principal === who.id) return actor.roles
      return
    }
    if (who.principal == null) return
    const person = this.identities.get(who.principal)
    if (!person?.active || person.kind !== 'person') return
    const grants = this.delegations.filter(d => d.actor === who.id && d.principal === who.principal)
    if (!grants.length) return
    const cap = grants.flatMap(d => d.roles)
    if (person.roles.includes('*')) return cap
    return person.roles.filter(role => cap.includes(role) || cap.includes('*'))
  }

  canRead(who: Actor, roles: readonly string[], item: SourceItem): boolean {
    const owner = this.claimOwners.get(item.id)
    if (owner !== undefined) {
      if (owner !== (who.principal ?? who.id) || (who.id !== owner && who.id !== item.author)) return false
    }
    return roles.includes(item.role) || roles.includes('*')
  }

  items() {
    return this.records.values()
  }

  claim(who: Actor, { title, body }: Claim): string {
    const roles = this.authorize(who)
    if (!roles?.includes('claims') && !roles?.includes('*')) throw new Error('Access denied')
    let id: string
    do { id = 'claim-' + this.nextClaim++ } while (this.records.has(id))
    this.claimOwners.set(id, who.principal ?? who.id)
    this.records.set(id, {
      id, title, body, source: this.space, version: '1', author: who.id,
      role: 'claims', status: 'claim',
    })
    return id
  }

  subscribe(types: readonly string[], receive: (event: SourceEvent) => void | Promise<void>) {
    const wanted = new Set(types)
    const listener = (event: SourceEvent) => {
      if (wanted.has(event.type)) return receive(event)
    }
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  async emit(event: SourceEvent) {
    const deliveries = [...this.listeners].map(async listener => listener(event))
    const results = await Promise.allSettled(deliveries)
    for (const result of results) {
      if (result.status === 'rejected') throw result.reason
    }
  }
}
