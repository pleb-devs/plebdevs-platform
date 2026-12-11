import { execFileSync } from "node:child_process"
import { PrismaPg } from "@prisma/adapter-pg"
import { PrismaClient } from "../src/generated/prisma"
import { previewDatabaseUrl, seedPreview } from "./seed/preview"

const connectionString = previewDatabaseUrl(process.env)
execFileSync("npm", ["run", "ci:migrate:deploy"], { stdio: "inherit" })

const db = new PrismaClient({ adapter: new PrismaPg({ connectionString }) })
try {
  await db.$transaction(seedPreview)
  console.log("Preview catalog ready.")
} finally {
  await db.$disconnect()
}
