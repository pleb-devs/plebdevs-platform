import {
  applyResolvedNoteToContentItem,
  resolveCatalogEventsByIdentity,
} from "@/lib/content-note-resolution"
import { withPreviewNotes } from "../../prisma/seed/preview-catalog"
import { resolveHomepageNotes } from "@/lib/homepage-notes.server"
import { copyConfig } from "@/lib/copy"
import { CourseAdapter, LessonAdapter, PurchaseAdapter, ResourceAdapter } from "@/lib/db-adapter"
import { resolvePreferredDisplayName } from "@/lib/profile-display"
import {
  type ContentItem,
  type Course,
  type NostrEvent,
  type Resource,
} from "@/data/types"

interface GetContentCatalogDataOptions {
  viewerUserId?: string | null
  includeLessonVideos: boolean
  includeLessonDocuments: boolean
  surface?: "homepage" | "library"
}

interface ContentCatalogData {
  items: ContentItem[]
  availableTags: string[]
}

type PurchaseSummary = NonNullable<ContentItem["purchases"]>[number]

const COURSE_NOTE_KINDS = [30004, 30023, 30402]
const RESOURCE_NOTE_KINDS = [30023, 30402, 30403]
const CONTENT_TYPE_NAMES = new Set(["course", "video", "document", "courses", "videos", "documents"])

function normalizeOverlayPurchases(
  purchases: Awaited<ReturnType<typeof PurchaseAdapter.findByUserWithResourcesOrCourses>>
): {
  resources: Map<string, PurchaseSummary[]>
  courses: Map<string, PurchaseSummary[]>
} {
  const resources = new Map<string, PurchaseSummary[]>()
  const courses = new Map<string, PurchaseSummary[]>()

  purchases.forEach((purchase) => {
    const normalizedPurchase: PurchaseSummary = {
      id: purchase.id,
      amountPaid: purchase.amountPaid,
      priceAtPurchase: purchase.priceAtPurchase ?? undefined,
      createdAt: purchase.createdAt.toISOString(),
      updatedAt: purchase.updatedAt.toISOString(),
    }

    if (purchase.resourceId) {
      const existing = resources.get(purchase.resourceId) ?? []
      existing.push(normalizedPurchase)
      resources.set(purchase.resourceId, existing)
    }

    if (purchase.courseId) {
      const existing = courses.get(purchase.courseId) ?? []
      existing.push(normalizedPurchase)
      courses.set(purchase.courseId, existing)
    }
  })

  return { resources, courses }
}

function getFallbackResourceType(resource: Resource): "video" | "document" {
  return resource.videoId || resource.videoUrl ? "video" : "document"
}

function buildAvailableTags(items: ContentItem[]): string[] {
  const tagCounts = new Map<string, number>()

  items.forEach((item) => {
    item.topics.forEach((topic) => {
      const normalizedTopic = topic?.toLowerCase().trim()
      if (!normalizedTopic || CONTENT_TYPE_NAMES.has(normalizedTopic)) {
        return
      }

      tagCounts.set(normalizedTopic, (tagCounts.get(normalizedTopic) ?? 0) + 1)
    })
  })

  return Array.from(tagCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([tag]) => tag)
}

async function getLinkedResourceIds(): Promise<Set<string>> {
  return new Set(await LessonAdapter.getDistinctResourceIds())
}

function normalizeCourseItem(
  course: Course,
  resolved: { note?: NostrEvent; noteResolved: boolean },
  overlayPurchases: Map<string, PurchaseSummary[]>
): ContentItem {
  const instructorPubkey = course.user?.pubkey || ""
  const instructor = resolvePreferredDisplayName({
    preferredNames: [],
    user: course.user,
    pubkey: instructorPubkey,
  })

  const baseItem: ContentItem = {
    id: course.id,
    type: "course",
    title: `Course ${course.id}`,
    description: "",
    category: "general",
    image: undefined,
    tags: [],
    instructor,
    instructorPubkey,
    createdAt: course.createdAt,
    updatedAt: course.updatedAt,
    price: course.price,
    isPremium: course.price > 0,
    rating: 4.5,
    published: true,
    topics: [],
    additionalLinks: [],
    noteId: course.noteId,
    purchases: overlayPurchases.get(course.id) ?? course.purchases,
    currency: "sats",
    enrollmentCount: 0,
    noteResolved: resolved.noteResolved,
  }

  return resolved.note ? applyResolvedNoteToContentItem(baseItem, resolved.note) : baseItem
}

function normalizeResourceItem(
  resource: Resource,
  resolved: { note?: NostrEvent; noteResolved: boolean },
  overlayPurchases: Map<string, PurchaseSummary[]>
): ContentItem {
  const fallbackType = getFallbackResourceType(resource)
  const instructorPubkey = resource.user?.pubkey || ""
  const instructor = resolvePreferredDisplayName({
    preferredNames: [],
    user: resource.user,
    pubkey: instructorPubkey,
  })
  const fallbackImage =
    fallbackType === "video" && resource.videoId
      ? `https://img.youtube.com/vi/${resource.videoId}/hqdefault.jpg`
      : undefined

  const baseItem: ContentItem = {
    id: resource.id,
    type: fallbackType,
    title: fallbackType === "video" ? `Video ${resource.id}` : `Document ${resource.id}`,
    description: "",
    category: "general",
    image: fallbackImage,
    tags: [],
    instructor,
    instructorPubkey,
    createdAt: resource.createdAt,
    updatedAt: resource.updatedAt,
    price: resource.price,
    isPremium: resource.price > 0,
    rating: 4.5,
    published: true,
    topics: [],
    additionalLinks: [],
    noteId: resource.noteId,
    purchases: overlayPurchases.get(resource.id) ?? resource.purchases,
    currency: "sats",
    viewCount: 0,
    noteResolved: resolved.noteResolved,
  }

  return resolved.note ? applyResolvedNoteToContentItem(baseItem, resolved.note) : baseItem
}

export async function getContentCatalogData({
  viewerUserId,
  includeLessonVideos,
  includeLessonDocuments,
  surface = "library",
}: GetContentCatalogDataOptions): Promise<ContentCatalogData> {
  const resolveNotes = surface === "homepage" ? resolveHomepageNotes : resolveCatalogEventsByIdentity
  const includeAnyLessonResources = includeLessonVideos || includeLessonDocuments

  const [courseRows, resourceRows] = await Promise.all([
    CourseAdapter.findAll(),
    ResourceAdapter.findAll({
      includeLessonResources: includeAnyLessonResources,
      userId: viewerUserId ?? undefined,
    }),
  ])

  // Local preview notes already have display metadata and never need relay lookups.
  const courses = withPreviewNotes(courseRows)
  const resources = withPreviewNotes(resourceRows)
  const remoteCourses = courses.filter(course => !course.note)
  const remoteResources = resources.filter(resource => !resource.note)
  const [courseResolution, resourceResolution, overlayPurchases, linkedResourceIds] = await Promise.all([
    remoteCourses.length > 0
      ? resolveNotes(
          remoteCourses.map((course) => ({
            id: course.id,
            noteId: course.noteId,
            authorPubkey: course.user?.pubkey,
            type: "course",
          })),
          COURSE_NOTE_KINDS
        )
      : Promise.resolve({
          eventsByEntityId: new Map<string, NostrEvent>(),
          unresolvedEntityIds: new Set<string>(),
        }),
    remoteResources.length > 0
      ? resolveNotes(
          remoteResources.map((resource) => ({
            id: resource.id,
            noteId: resource.noteId,
            authorPubkey: resource.user?.pubkey,
            type: getFallbackResourceType(resource),
          })),
          RESOURCE_NOTE_KINDS
        )
      : Promise.resolve({
          eventsByEntityId: new Map<string, NostrEvent>(),
          unresolvedEntityIds: new Set<string>(),
        }),
    viewerUserId
      ? PurchaseAdapter.findByUserWithResourcesOrCourses(
          viewerUserId,
          [],
          courses.map((course) => course.id)
        )
      : Promise.resolve([]),
    includeLessonVideos !== includeLessonDocuments && includeAnyLessonResources
      ? getLinkedResourceIds()
      : Promise.resolve(new Set<string>()),
  ])

  const normalizedOverlay = normalizeOverlayPurchases(overlayPurchases)

  const courseItems = courses.map((course) =>
    normalizeCourseItem(
      course,
      {
        note: course.note ?? courseResolution.eventsByEntityId.get(course.id),
        noteResolved: !courseResolution.unresolvedEntityIds.has(course.id),
      },
      normalizedOverlay.courses
    )
  )

  const resourceItems = resources
    .map((resource) =>
      normalizeResourceItem(
        resource,
        {
          note: resource.note ?? resourceResolution.eventsByEntityId.get(resource.id),
          noteResolved: !resourceResolution.unresolvedEntityIds.has(resource.id),
        },
        normalizedOverlay.resources
      )
    )
    .filter((item) => {
      if (!linkedResourceIds.has(item.id)) {
        return true
      }

      if (item.type === "video" && !includeLessonVideos) {
        return false
      }

      if (item.type === "document" && !includeLessonDocuments) {
        return false
      }

      return true
    })

  const items = [...courseItems, ...resourceItems]

  return {
    items,
    availableTags: buildAvailableTags(items),
  }
}

export const contentCatalogCopy = {
  contentLibrary: copyConfig.contentLibrary,
  pricing: copyConfig.pricing,
}
