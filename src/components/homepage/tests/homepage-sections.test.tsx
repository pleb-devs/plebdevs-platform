// @vitest-environment jsdom

import React, { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { expect, it, vi } from "vitest"
import type { NostrEvent } from "snstr"

import type { ContentItem } from "@/data/types"
import { HomepageSections } from "@/components/homepage/homepage-section-carousel"
import { NostrFetchService } from "@/lib/nostr-fetch-service"

vi.mock("@/components/layout", () => ({ Section: "section" }))
vi.mock("@/components/ui/content-card", () => ({
  ContentCard: ({ item }: { item: ContentItem }) => createElement("article", null, item.title),
}))
vi.mock("@/components/ui/carousel", () => ({
  Carousel: "div", CarouselContent: "div", CarouselItem: "div",
  CarouselPrevious: () => null, CarouselNext: () => null,
}))

it("moves a fallback document into Videos once its relay note arrives", async () => {
  vi.stubGlobal("React", React)
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  const item: ContentItem = {
    id: "workshop", type: "document", title: "Document workshop", description: "",
    category: "general", instructor: "Author", instructorPubkey: "b".repeat(64),
    rating: 4.5, isPremium: false, price: 0, currency: "sats", published: true,
    tags: [], topics: [], additionalLinks: [], createdAt: "2026-01-01", updatedAt: "2026-01-01",
    noteId: "a".repeat(64), noteResolved: false,
  }
  const note: NostrEvent = {
    id: "a".repeat(64), pubkey: "b".repeat(64), kind: 30023, created_at: 100,
    tags: [["d", item.id], ["title", "Video workshop"], ["t", "video"]],
    content: "", sig: "c".repeat(128),
  }
  const fetchNotes = vi.spyOn(NostrFetchService, "fetchEventsByDTags").mockResolvedValue(new Map([[item.id, note]]))
  const container = document.createElement("div")
  const root = createRoot(container)
  const cardIn = (title: string) => Array.from(container.querySelectorAll("section"))
    .find((section) => section.querySelector("h2")?.textContent === title)?.querySelector("article")?.textContent
  try {
    act(() => root.render(createElement(HomepageSections, { items: [item] })))
    expect(cardIn("Documents")).toBe("Document workshop")
    await act(async () => { await Promise.resolve() })
    expect(cardIn("Videos")).toBe("Video workshop")
    expect(cardIn("Documents")).toBeUndefined()
    expect(fetchNotes).toHaveBeenCalledTimes(1)
  } finally {
    act(() => root.unmount())
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})
