import { createHash } from "node:crypto"
import type { NostrEvent } from "snstr"

export const previewAuthor = {
  id: "56ce93e9-6fca-4b4f-88b1-aa32db019ea0",
  displayName: "PlebDevs Preview",
}

interface PreviewItem {
  id: string
  title: string
  summary: string
  topic: string
  content?: string
  videoUrl?: string
}

export const previewCourse: PreviewItem = {
  id: "5737e5fb-13cd-43ef-ae10-3fb792735f60",
  title: "Run a language model offline",
  summary: "Choose a local model and test a private workspace with the network disconnected.",
  topic: "ai",
}

export const previewLessons = [
  {
    id: "58829bf3-0992-482d-b196-eb515eb6faea",
    title: "Choose a model for your machine",
    summary: "Compare model size, context length and memory use.",
    topic: "ai",
    content: "Record the available memory on your machine. Load a small quantized model, ask a short question and measure the peak memory use. Repeat with a longer prompt. How much room is left for other applications?",
  },
  {
    id: "c82ac4ba-8087-40b1-96d5-2fe5a78b8fca",
    title: "Test an offline session",
    summary: "Check which parts of your workflow can run locally.",
    topic: "privacy",
    content: "Once the model is cached, disconnect from the network. Start a new chat and ask the model to summarize a fictional meeting. Check whether search, embeddings and chat history still work.",
  },
]

export const previewResources: PreviewItem[] = [
  ...previewLessons,
  {
    id: "79be985e-e8f5-4134-9349-64319d65335d",
    title: "Map your data before choosing a tool",
    summary: "Trace a sample prompt from input to storage.",
    topic: "privacy",
    content: "## A five-minute exercise\n\nWrite down where your prompt, attached files and reply travel. Mark any external services, local logs and backups. Repeat with history disabled and compare your two maps.",
  },
  {
    id: "7fde6c6f-b416-41e4-8ab2-b0d432336722",
    title: "How Bitcoin works",
    summary: "Follow a transaction from a digital signature to a block.",
    topic: "bitcoin",
    content: "Watch the walkthrough and identify the different jobs performed by digital signatures, hash functions and proof of work.",
    videoUrl: "https://www.youtube.com/watch?v=bBC-nXj3Ng4",
  },
]

export function previewNoteId(id: string) {
  return createHash("sha256").update("plebdevs-preview:" + id).digest("hex")
}

// Unsigned, server-local display data. No relay publishing or signing keys.
export function previewNote(id: string, noteId?: string | null): NostrEvent | undefined {
  if (process.env.VERCEL_ENV !== "preview" || !noteId) return
  const item = id === previewCourse.id ? previewCourse : previewResources.find(resource => resource.id === id)
  if (!item || noteId !== previewNoteId(id)) return

  const course = item === previewCourse
  const tags = [
    ["d", id], ["title", item.title], [course ? "description" : "summary", item.summary],
    ["t", item.topic], ["author", previewAuthor.displayName],
  ]
  if (item.videoUrl) tags.push(["t", "video"], ["video", item.videoUrl])

  return {
    id: noteId, kind: course ? 30004 : 30023, tags, pubkey: "", sig: "",
    created_at: 1767225600,
    content: item.content ?? item.summary,
  }
}

type PreviewRow = { id: string; noteId?: string | null }

export function withPreviewNotes<T extends PreviewRow>(rows: T[]): Array<T & { note?: NostrEvent }> {
  if (process.env.VERCEL_ENV !== "preview") return rows
  return rows.map(row => ({ ...row, note: previewNote(row.id, row.noteId) }))
}

export function withPreviewLessons<T extends { resource?: PreviewRow }>(lessons: T[]) {
  if (process.env.VERCEL_ENV !== "preview") return lessons
  return lessons.map(lesson => {
    const resource = lesson.resource
    if (!resource) return lesson
    const note = previewNote(resource.id, resource.noteId)
    return note ? { ...lesson, resource: { ...resource, note } } : lesson
  })
}
