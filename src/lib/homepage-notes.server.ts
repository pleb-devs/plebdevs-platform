import { RelayPool, type Filter, type NostrEvent } from "snstr"

import { globalCache } from "@/lib/cache"
import type { CatalogNoteEntity } from "@/lib/content-note-resolution"
import { selectPreferredEventByPriority } from "@/lib/nostr-event-priority"
import { DTAG_EVENT_PRIORITY, EVENT_ID_BATCH_SIZE, NostrFetchService } from "@/lib/nostr-fetch-service"
import { getRelays, sanitizeRelayHints } from "@/lib/nostr-relays.server"
import { extractRelayHintsFromDecodedData } from "@/lib/relay-hints"
import { resolveUniversalId } from "@/lib/universal-router"

// One deadline for all relays. The carousel can repair missing notes after hydration.
const HOMEPAGE_RELAY_TIMEOUT_MS = 1500

async function queryRelays(batches: Filter[][], relays: string[]) {
  const pool = new RelayPool(relays, {
    relayOptions: { autoReconnect: false, connectionTimeout: HOMEPAGE_RELAY_TIMEOUT_MS },
  })
  try {
    // A multi-relay snstr subscription waits for the slowest connection before sending REQ.
    const results = await Promise.all(relays.flatMap((relay) =>
      batches.map((filters) =>
        NostrFetchService.fetchEventsByFilters(filters, pool, [relay], HOMEPAGE_RELAY_TIMEOUT_MS)
      )
    ))
    return results.flat()
  } finally {
    await pool.close()
  }
}

function buildBatch(entities: CatalogNoteEntity[], kinds: number[], relays: Set<string>) {
  const addresses = new Map<string, Filter>()
  const ids = new Set<string>()
  const addAddress = (author: string, identifier: string, allowedKinds: number[]) => {
    const key = JSON.stringify([author, allowedKinds])
    const existing = addresses.get(key)
    if (existing?.["#d"]) {
      existing["#d"].push(identifier)
    } else {
      addresses.set(key, { kinds: allowedKinds, authors: author ? [author] : undefined, "#d": [identifier] })
    }
  }

  // Request current addresses and legacy references together, retaining address precedence.
  const lookups = entities.map(({ id, authorPubkey, noteId }) => {
    const author = authorPubkey?.trim().toLowerCase() || ""
    addAddress(author, id, kinds)
    const ref = noteId ? resolveUniversalId(noteId) : null
    const data = ref?.decodedData
    for (const relay of sanitizeRelayHints(extractRelayHintsFromDecodedData(data))) relays.add(relay)
    if (ref?.idType === "naddr" && data && typeof data === "object" && "identifier" in data && kinds.includes(data.kind)) {
      if (data.identifier !== id || (author && data.pubkey !== author)) {
        addAddress(data.pubkey, data.identifier, [data.kind])
      }
      return { id, author, address: data }
    }
    if (ref && ["hex", "note", "nevent"].includes(ref.idType)) {
      const eventId = ref.resolvedId.toLowerCase()
      ids.add(eventId)
      return { id, author, eventId }
    }
    return { id, author }
  })

  const filters = Array.from(addresses.values())
  if (ids.size) filters.push({ ids: Array.from(ids), kinds })
  return { lookups, filters }
}

export async function resolveHomepageNotes(entities: CatalogNoteEntity[], kinds: number[]) {
  const relays = new Set(getRelays())
  const batches = []
  for (let i = 0; i < entities.length; i += EVENT_ID_BATCH_SIZE) {
    batches.push(buildBatch(entities.slice(i, i + EVENT_ID_BATCH_SIZE), kinds, relays))
  }
  const filters = batches.map((batch) => batch.filters)
  const lookups = batches.flatMap((batch) => batch.lookups)

  // Only public relay responses are shared. Purchases and prices are joined per request.
  const urls = Array.from(relays)
  const key = "homepage:notes:" + JSON.stringify([urls, filters])
  const events = await globalCache.get(key, () => queryRelays(filters, urls), 60_000)
  const byId = new Map<string, NostrEvent>()
  const byAddress = new Map<string, NostrEvent>()
  for (const event of events) {
    if (!kinds.includes(event.kind)) continue
    byId.set(event.id, event)
    const d = event.tags.find(([name]) => name === "d")?.[1]
    if (!d) continue
    for (const address of [`${event.pubkey}:${d}`, `:${d}`, `${event.kind}:${event.pubkey}:${d}`]) {
      byAddress.set(address, selectPreferredEventByPriority(byAddress.get(address), event, DTAG_EVENT_PRIORITY))
    }
  }

  const eventsByEntityId = new Map<string, NostrEvent>()
  const unresolvedEntityIds = new Set<string>()
  for (const { id, author, address, eventId } of lookups) {
    const note = byAddress.get(`${author}:${id}`)
      ?? (address && byAddress.get(`${address.kind}:${address.pubkey}:${address.identifier}`))
      ?? (eventId && byId.get(eventId))
    if (note) eventsByEntityId.set(id, note)
    else unresolvedEntityIds.add(id)
  }
  return { eventsByEntityId, unresolvedEntityIds }
}
