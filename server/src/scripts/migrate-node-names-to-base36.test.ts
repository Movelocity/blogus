import assert from "node:assert/strict";
import test from "node:test";
import { isBase36Slug } from "../lib/base36-slug.js";
import { planSpaceNodeBase36Migrations } from "./migrate-node-names-to-base36.js";

test("planSpaceNodeBase36Migrations migrates non-base36 names and skips existing 6-char base36", () => {
  const candidates = ["k4m9p2", "k4m9p2", "x7q2w1"];
  let idx = 0;
  const plan = planSpaceNodeBase36Migrations(
    [
      {
        id: "n1",
        spaceId: "s1",
        parentId: null,
        kind: "doc",
        name: "测试",
        createdAt: "2026-01-01T00:00:00.000Z"
      },
      {
        id: "n2",
        spaceId: "s1",
        parentId: null,
        kind: "doc",
        name: "han-zi-zhuan-pin-yin",
        createdAt: "2026-01-02T00:00:00.000Z"
      },
      {
        id: "n3",
        spaceId: "s1",
        parentId: null,
        kind: "doc",
        name: "abc123",
        createdAt: "2026-01-03T00:00:00.000Z"
      }
    ],
    () => candidates[idx++] ?? "z9y8x7"
  );

  assert.deepEqual(
    plan.map((p) => ({ id: p.id, oldName: p.oldName, newName: p.newName })),
    [
      { id: "n1", oldName: "测试", newName: "k4m9p2" },
      { id: "n2", oldName: "han-zi-zhuan-pin-yin", newName: "x7q2w1" }
    ]
  );
  assert.equal(plan.every((p) => isBase36Slug(p.newName)), true);
});
