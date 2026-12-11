import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { encodeAddress, RelayPool, type NostrEvent } from "snstr"

import { globalCache } from "@/lib/cache"
import { resolveHomepageNotes } from "@/lib/homepage-notes.server"
import { getContentCatalogData } from "@/lib/content-catalog.server"
import { sliceHomepageSections } from "@/lib/content-config"
import { EVENT_ID_BATCH_SIZE } from "@/lib/nostr-fetch-service"
import { getRelays } from "@/lib/nostr-relays"

const author = "b".repeat(64)
const resource = {
  id: "resource-1",
  noteId: "a".repeat(64),
  user: { pubkey: author },
  price: 0,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
}

vi.mock("@/lib/db-adapter", () => ({
  CourseAdapter: { findAll: async () => [] },
  ResourceAdapter: {
    findAll: async ({ userId }: { userId?: string }) => [
      { ...resource, purchases: userId ? [{ id: userId }] : [] },
    ],
  },
  PurchaseAdapter: { findByUserWithResourcesOrCourses: async () => [] },
}))

const loadHomepage = (viewerUserId: string | null = null) => getContentCatalogData({
  surface: "homepage",
  viewerUserId,
  includeLessonVideos: false,
  includeLessonDocuments: false,
})

const note: NostrEvent = {
  id: "c".repeat(64),
  pubkey: author,
  kind: 30023,
  created_at: 100,
  tags: [["d", resource.id], ["title", "Published title"]],
  content: "",
  sig: "d".repeat(128),
}

describe("homepage catalog", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    globalCache.clear()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it("keeps cards available when every relay stalls without stacking retries", async () => {
    const subscribe = vi.spyOn(RelayPool.prototype, "subscribe").mockResolvedValue({ close: vi.fn() })
    const start = Date.now()
    const result = loadHomepage()
    await vi.runAllTimersAsync()
    const { items } = await result
    expect(sliceHomepageSections(items).documents[0]).toMatchObject({
      id: resource.id, noteId: resource.noteId, noteResolved: false,
    })
    expect(Date.now() - start).toBeLessThanOrEqual(2000)
    expect(subscribe.mock.calls.length).toBeLessThanOrEqual(getRelays().length)
  })

  it("keeps healthy relay results, closes stalled subscriptions and shares only public data", async () => {
    const close = vi.fn()
    const subscribe = vi.spyOn(RelayPool.prototype, "subscribe").mockImplementation(
      async ([relay], _filters, onEvent, onEOSE) => {
        if (relay === getRelays()[0]) {
          onEvent(note, relay)
          onEvent({ ...note, id: resource.noteId, tags: [], created_at: 200 }, relay)
          onEvent({ ...note, id: "foreign", pubkey: "f".repeat(64), created_at: 300 }, relay)
          onEOSE?.()
        }
        return { close }
      }
    )

    const visitors = Promise.all([loadHomepage("buyer"), loadHomepage()])
    await vi.runAllTimersAsync()
    const [buyer, guest] = await visitors
    expect(buyer.items[0]).toMatchObject({ title: "Published title", purchases: [{ id: "buyer" }] })
    expect(guest.items[0]).toMatchObject({ noteId: note.id, noteResolved: true, purchases: [] })
    expect((await loadHomepage("other")).items[0].purchases).toEqual([{ id: "other" }])
    expect(subscribe).toHaveBeenCalledTimes(getRelays().length)
    expect(close).toHaveBeenCalledTimes(getRelays().length)
  })

  it("resolves legacy IDs and exact NIP-19 addresses in the same round as current identifiers", async () => {
    const address = encodeAddress({ identifier: "legacy", pubkey: author, kind: 30023 })
    const subscribe = vi.spyOn(RelayPool.prototype, "subscribe").mockImplementation(
      async ([relay], _filters, onEvent, onEOSE) => {
        onEvent({ ...note, tags: [["d", "legacy"]] }, relay)
        onEvent({ ...note, id: resource.noteId, tags: [] }, relay)
        onEvent({ ...note, id: "wrong-kind", tags: [["d", "legacy"]], kind: 30402, created_at: 200 }, relay)
        onEOSE?.()
        return { close: vi.fn() }
      }
    )

    const pending = resolveHomepageNotes([
      { id: "first", noteId: address, authorPubkey: author, type: "document" },
      { id: "second", noteId: resource.noteId, authorPubkey: author, type: "document" },
    ], [30023, 30402])

    await vi.runAllTimersAsync()
    const result = await pending
    expect(result.eventsByEntityId.get("first")?.id).toBe(note.id)
    expect(result.eventsByEntityId.get("second")?.id).toBe(resource.noteId)
    expect(subscribe.mock.calls[0][1]).toEqual(expect.arrayContaining([
      expect.objectContaining({ authors: [author], "#d": ["first", "second"] }),
      expect.objectContaining({ authors: [author], "#d": ["legacy"], kinds: [30023] }),
      expect.objectContaining({ ids: [resource.noteId] }),
    ]))
  })

  it("splits large catalogs into concurrent subscriptions and merges their results", async () => {
    const entities = Array.from({ length: EVENT_ID_BATCH_SIZE + 1 }, (_, index) => ({
      id: `resource-${index}`,
      type: "document" as const,
      authorPubkey: author,
      noteId: index.toString(16).padStart(64, "0"),
    }))
    const subscribe = vi.spyOn(RelayPool.prototype, "subscribe").mockImplementation(
      async ([relay], filters, onEvent) => {
        for (const filter of filters) {
          for (const id of filter.ids ?? []) onEvent({ ...note, id, tags: [] }, relay)
        }
        return { close: vi.fn() }
      }
    )
    const start = Date.now()
    const pending = resolveHomepageNotes(entities, [30023])
    await vi.runAllTimersAsync()
    const result = await pending
    expect(result.eventsByEntityId.size).toBe(entities.length)
    expect(Date.now() - start).toBeLessThanOrEqual(2000)
    for (const [, filters] of subscribe.mock.calls) {
      expect(filters.flatMap((filter) => filter.ids ?? []).length).toBeLessThanOrEqual(EVENT_ID_BATCH_SIZE)
    }
  })
})
