import { createHash } from "node:crypto"
import type { Prisma } from "../../src/generated/prisma"
import { previewAuthor, previewCourse, previewLessons, previewNoteId, previewResources } from "./preview-catalog"

// Check the target before Prisma runs any migration, including on branch overrides.
export function previewDatabaseUrl(env: Record<string, string | undefined>): string {
  const url = env.DATABASE_URL
  if (env.VERCEL !== "1" || env.VERCEL_ENV !== "preview" || !url ||
      createHash("sha256").update(url).digest("hex") !== env.PREVIEW_DATABASE_URL_SHA256) {
    throw new Error("Preview setup requires a Vercel preview and the pinned preview database.")
  }
  return url
}

export async function seedPreview(tx: Prisma.TransactionClient) {
  // Stable IDs and INSERT ... ON CONFLICT DO NOTHING preserve edits on repeat builds.
  const userId = previewAuthor.id
  const courseId = previewCourse.id
  await tx.user.createMany({ data: [previewAuthor], skipDuplicates: true })
  await tx.course.createMany({
    data: [{ id: courseId, userId, noteId: previewNoteId(courseId) }],
    skipDuplicates: true,
  })
  await tx.resource.createMany({
    data: previewResources.map(item => ({
      id: item.id, userId, noteId: previewNoteId(item.id),
      videoUrl: item.videoUrl,
    })),
    skipDuplicates: true,
  })
  await tx.lesson.createMany({
    data: previewLessons.map(({ id }, index) => ({ courseId, resourceId: id, index })),
    skipDuplicates: true,
  })
}
