export interface Actor {
  readonly id: string
  readonly principal?: string | null
}

export interface Identity {
  kind: 'person' | 'agent' | 'code' | 'connector'
  active: boolean
  roles: readonly string[]
}

export interface Claim {
  title: string
  body: string
}

export interface Item extends Claim {
  id: string
  source: string
  version: string
  author: string
  status: 'claim' | 'accepted'
  kind: 'data'
}

export interface Pointer {
  itemId: string
  scheme: string
  version: string
}

export interface Content {
  kind: 'data'
  text: string
}

export interface SourceItem extends Omit<Item, 'kind'> {
  role: string
  // For an active intent, title is the goal and body is the reason.
  boot?: { type: 'intent' | 'rule', priority: number }
  scheme?: string
}

export interface BootEntry {
  type: 'intent' | 'rule'
  item: Item
}

export interface BootCard {
  who: string
  principal: string | null
  space: string
  task?: string
  entries: BootEntry[]
}

export interface SourceEvent {
  type: string
  itemId: string
}

export interface Card {
  type: string
  item: Item
}

export interface PushSpec {
  who: Actor
  types: readonly string[]
}

export type Unsubscribe = () => void
export type Resolver = (who: Actor, pointer: Pointer) => Promise<Content>

// Each source serves one space. The host authenticates the caller.
// authorize returns the current effective roles, or undefined on refusal.
export interface ContextSource {
  readonly space: string
  authorize(who: Actor): readonly string[] | undefined
  canRead(who: Actor, roles: readonly string[], item: SourceItem): boolean
  items(): Iterable<SourceItem>
  claim(who: Actor, claim: Claim): string
  readonly resolvers: ReadonlyMap<string, Resolver>
  subscribe(types: readonly string[], receive: (event: SourceEvent) => void): Unsubscribe
}

export interface ContextDriver {
  boot(who: Actor, principal: string | null, task?: string): Promise<BootCard>
  recall(who: Actor, query: string, limit?: number): Promise<Item[]>
  capture(who: Actor, item: Claim): Promise<string>
  resolve(who: Actor, pointer: Pointer): Promise<Content>
  push(subscription: PushSpec, deliver: (card: Card) => void): Unsubscribe
}
