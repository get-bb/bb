import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    include: [
      "test/node.test.ts",
      "test/lock.test.ts",
      "test/replication.test.ts",
      "test/litestream.test.ts",
      "test/litestream-real.test.ts",
      "test/eviction.test.ts",
      "test/s3-blobs.test.ts",
    ],
  },
})
