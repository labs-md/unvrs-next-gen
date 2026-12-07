import type { Actor, BootCard, ContextDriver, ContextSource, Item, SourceItem } from './types'

export * from './types'
export { MemorySource } from './memory'

function data(item: SourceItem): Item {
  const { id, source, version, author, title, body, status } = item
  return { kind: 'data', id, source, version, author, title, body, status }
}

function tokens(text: string): string[] {
  return text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
}

function byId(a: SourceItem, b: SourceItem): number {
  return a.id < b.id ? -1 : Number(a.id > b.id)
}

export function createDriver(source: ContextSource, bootBytes = 2048): ContextDriver {
  if (!Number.isSafeInteger(bootBytes) || bootBytes <= 0) throw new Error('Invalid boot budget')
  const fits = (card: BootCard) => new TextEncoder().encode(JSON.stringify(card)).length <= bootBytes
  function authority(who: Actor) {
    const roles = source.authorize(who)
    if (!roles) throw new Error('Access denied')
    return roles
  }
  function visible(who: Actor) {
    const roles = authority(who)
    return Array.from(source.items()).filter(item => source.canRead(who, roles, item))
  }

  return {
    async boot(who, principal, task) {
      if (who.principal !== undefined && who.principal !== principal) throw new Error('Principal mismatch')
      const items = visible({ id: who.id, principal })
      const card: BootCard = { who: who.id, principal, space: source.space, entries: [] }
      if (!fits(card)) throw new Error('Boot budget cannot fit identity')
      if (task !== undefined) {
        card.task = ''
        if (fits(card)) {
          for (const char of task) {
            card.task += char
            if (!fits(card)) {
              card.task = card.task.slice(0, -char.length)
              break
            }
          }
        } else delete card.task
      }
      const entries = items.flatMap(item => item.boot && item.status === 'accepted' ? [{ item, boot: item.boot }] : [])
      entries.sort((a, b) => b.boot.priority - a.boot.priority || byId(a.item, b.item))
      for (const { item, boot } of entries) {
        card.entries.push({ type: boot.type, item: data(item) })
        if (!fits(card)) card.entries.pop()
      }
      return card
    },

    async recall(who, query, limit = 10) {
      if (!Number.isSafeInteger(limit) || limit < 0) throw new Error('Invalid recall limit')
      const terms = new Set(tokens(query))
      const matches = (text: string) => tokens(text).filter(word => terms.has(word)).length
      return visible(who)
        .map(item => ({ item, score: 3 * matches(item.title) + matches(item.body) }))
        .filter(hit => hit.score > 0)
        .sort((a, b) => b.score - a.score || byId(a.item, b.item))
        .slice(0, limit)
        .map(hit => data(hit.item))
    },

    async capture(who, { title, body }) {
      authority(who)
      return source.claim(who, { title, body })
    },

    async resolve(who, pointer) {
      const item = visible(who).find(item => item.id === pointer.itemId)
      if (!item || item.scheme !== pointer.scheme || item.version !== pointer.version) {
        throw new Error('Pointer unavailable')
      }
      const resolver = source.resolvers.get(pointer.scheme)
      if (!resolver) throw new Error('Unknown pointer scheme')
      return resolver(who, { itemId: item.id, version: item.version, scheme: item.scheme })
    },

    push(subscription, deliver) {
      const who = { ...subscription.who }
      authority(who)
      const types = [...subscription.types]
      return source.subscribe(types, event => {
        const roles = source.authorize(who)
        if (!roles || !types.includes(event.type)) return
        const item = Array.from(source.items()).find(item => item.id === event.itemId)
        if (item && source.canRead(who, roles, item)) deliver({ type: event.type, item: data(item) })
      })
    },
  }
}
