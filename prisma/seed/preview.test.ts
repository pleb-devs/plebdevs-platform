import { createHash } from "node:crypto"
import { PrismaPg } from "@prisma/adapter-pg"
import { afterEach, describe, expect, it, vi } from "vitest"
import { PrismaClient } from "../../src/generated/prisma"
import { formatNoteIdentifier } from "../../src/lib/note-identifiers"
import { parseCourseEvent, parseEvent } from "../../src/data/types"
import { previewDatabaseUrl, seedPreview } from "./preview"
import { previewAuthor, previewCourse, previewLessons, previewNote, previewNoteId, previewResources } from "./preview-catalog"

const url = "postgresql://localhost/preview"
const env = {
  VERCEL: "1", VERCEL_ENV: "preview", DATABASE_URL: url,
  PREVIEW_DATABASE_URL_SHA256: createHash("sha256").update(url).digest("hex"),
}

describe("preview setup", () => {
  afterEach(() => vi.unstubAllEnvs())

  it("requires both Vercel preview context and an exact database match", () => {
    expect(previewDatabaseUrl(env)).toBe(url)
    for (const override of [
      { VERCEL_ENV: "production" }, { VERCEL_ENV: "development" }, { VERCEL: undefined },
      { DATABASE_URL: undefined }, { DATABASE_URL: url + "-other" }, { PREVIEW_DATABASE_URL_SHA256: undefined },
    ]) {
      expect(() => previewDatabaseUrl({ ...env, ...override })).toThrow("pinned preview database")
    }
  })

  it("keeps fixture metadata local to matching preview records", () => {
    const id = previewCourse.id
    vi.stubEnv("VERCEL_ENV", "production")
    expect(previewNote(id, previewNoteId(id))).toBeUndefined()
    vi.stubEnv("VERCEL_ENV", "preview")
    expect(previewNote(id, "another-note")).toBeUndefined()
    expect(previewNote("another-id", previewNoteId("another-id"))).toBeUndefined()
    expect(parseCourseEvent(previewNote(id, previewNoteId(id))!).title).toBe(previewCourse.title)
    for (const resource of previewResources) {
      const event = previewNote(resource.id, previewNoteId(resource.id))!
      expect(formatNoteIdentifier(event, resource.id)).toBeUndefined()
      expect(parseEvent(event)).toMatchObject({
        title: resource.title, type: resource.videoUrl ? "video" : "document",
      })
    }
  })

  it.runIf(process.env.RUN_DB_TESTS === "true")("seeds once and preserves preview edits on rerun", async () => {
    const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) })
    const rollback = new Error("rollback preview test")
    try {
      await expect(db.$transaction(async tx => {
        await seedPreview(tx)
        await tx.user.update({ where: { id: previewAuthor.id }, data: { displayName: "Edited" } })
        await seedPreview(tx)
        const author = await tx.user.findUniqueOrThrow({
          where: { id: previewAuthor.id },
          include: { role: true, courses: { include: { lessons: { orderBy: { index: "asc" } } } }, resources: true },
        })
        expect(author).toMatchObject({ displayName: "Edited", email: null, pubkey: null, privkey: null, role: null })
        expect(author.courses).toHaveLength(1)
        expect(author.resources).toHaveLength(previewResources.length)
        expect(author.courses[0].lessons.map(lesson => lesson.resourceId)).toEqual(previewLessons.map(item => item.id))
        throw rollback
      })).rejects.toBe(rollback)
    } finally {
      await db.$disconnect()
    }
  })
})
