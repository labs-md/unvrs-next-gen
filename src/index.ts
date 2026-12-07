import type { Actor, BootCard, ContextDriver, ContextSource, Item, SourceItem } from './types'

export * from './types'
export { MemorySource } from './memory'

/** Surround retrieved text with a fresh boundary before inserting it in a prompt. */
export function fenceRetrievedText(text: string): string {
  const boundary = 'DATA-' + crypto.randomUUID()
  return boundary + '\n' + text + '\n' + boundary
}

const encoder = new TextEncoder()
function jsonBytes(value: BootCard | string): number {
  return encoder.encode(JSON.stringify(value)).length
}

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
  const fits = (card: BootCard) => jsonBytes(card) <= bootBytes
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
      const entries = items.flatMap(item => item.boot && item.status === 'accepted' ? [{ item, boot: item.boot }] : [])
      entries.sort((a, b) => {
        if (a.boot.type !== b.boot.type) return a.boot.type === 'intent' ? -1 : 1
        return b.boot.priority - a.boot.priority || byId(a.item, b.item)
      })
      const intents = entries.filter(entry => entry.boot.type === 'intent').length
      const omitted = { intents, rules: entries.length - intents }
      const card: BootCard = { who: who.id, principal, space: source.space, entries: [], omitted }
      // Reserve the smaller JSON representation before adding entries.
      const marker = '…'
      const markerBytes = jsonBytes(marker) - 2
      if (task !== undefined) {
        card.task = marker
        card.taskTruncated = true
        const reserved = jsonBytes(card)
        // A short complete task may cost less than the explicit truncation flag.
        if (task.length <= reserved) {
          const complete = { ...card, task }
          delete complete.taskTruncated
          if (jsonBytes(complete) <= reserved) {
            card.task = task
            delete card.taskTruncated
          }
        }
      }
      if (!fits(card)) throw new Error('Boot budget cannot fit required fields')
      for (const { item, boot } of entries) {
        const group = boot.type === 'intent' ? 'intents' : 'rules'
        omitted[group]--
        card.entries.push({ type: boot.type, item: data(item) })
        if (!fits(card)) {
          card.entries.pop()
          omitted[group]++
        }
      }
      if (task !== undefined && card.taskTruncated) {
        card.task = ''
        delete card.taskTruncated
        const room = bootBytes - jsonBytes(card)
        // Each code unit needs at least one JSON byte.
        if (task.length <= room && jsonBytes(task) - 2 <= room) {
          card.task = task
        } else {
          card.taskTruncated = true
          let remaining = bootBytes - jsonBytes(card) - markerBytes
          for (const char of task) {
            remaining -= jsonBytes(char) - 2
            if (remaining < 0) break
            card.task += char
          }
          card.task += marker
        }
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
      const actor = { ...who }
      const { itemId, version, scheme } = pointer
      function currentItem() {
        const item = visible(actor).find(item => item.id === itemId)
        if (!item || item.scheme !== scheme || item.version !== version) throw new Error('Pointer unavailable')
        return item
      }
      const origin = currentItem().source
      const resolver = source.resolvers.get(scheme)
      if (!resolver) throw new Error('Unknown pointer scheme')
      const result = await resolver({ ...actor }, { itemId, version, scheme })
      if (!result || typeof result !== 'object' || !('text' in result)) throw new Error('Invalid resolver content')
      const text = result.text
      if (typeof text !== 'string') throw new Error('Invalid resolver content')
      if (currentItem().source !== origin) throw new Error('Pointer unavailable')
      return { kind: 'data', text, source: origin, version }
    },

    push(subscription, deliver) {
      const who = { ...subscription.who }
      authority(who)
      const { onError } = subscription
      const types = [...subscription.types]
      async function report(error: unknown) {
        try { await onError?.(error) } catch { /* A reporter cannot interrupt other subscribers. */ }
      }
      return source.subscribe(types, async event => {
        try {
          if (!types.includes(event.type)) return
          const roles = source.authorize(who)
          if (!roles) return
          const item = Array.from(source.items()).find(item => item.id === event.itemId)
          if (item && source.canRead(who, roles, item)) await deliver({ type: event.type, item: data(item) })
        } catch (error) {
          await report(error)
        }
      })
    },
  }
}
