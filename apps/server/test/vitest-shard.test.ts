import { expect, it } from "vitest";
import { serverTestShard } from "./setup/server-shard.js";

it.each([2, 3])(
  "partitions server specs exactly once across %i shards",
  (count) => {
    const harness = Array.from({ length: 7 }, (_, i) => ({
      moduleId: `test/providers/bb-harness-${i}.test.ts`,
    }));
    const files = [
      { moduleId: "test/a/same.test.ts" },
      ...harness,
      { moduleId: "test/b/same.test.ts" },
    ];
    const shards = Array.from({ length: count }, (_, i) => {
      const shard = { index: i + 1, count };
      const group = serverTestShard(files, shard);
      expect(serverTestShard([...files].reverse(), shard)).toEqual(group);
      const heavy = group.filter((file) => harness.includes(file));
      expect(heavy).toEqual(serverTestShard(harness, shard));
      expect(heavy.length).toBeLessThanOrEqual(
        Math.ceil(harness.length / count),
      );
      return group;
    });
    expect(
      shards
        .flat()
        .map((file) => file.moduleId)
        .sort(),
    ).toEqual(files.map((file) => file.moduleId).sort());
  },
);
