import assert from "node:assert/strict";
import test from "node:test";
import type { FsTreeNode } from "@blogus/shared";
import { normalizeStoredConfig, resolveEffectiveConfig } from "./config.js";
import { compactHitTitle, formatTreeLines } from "./format-tree.js";
import { parseCliTargetInput } from "./target.js";

test("parseCliTargetInput normalizes full web URLs, encoded paths, /spaces prefix, and /n/:id shortlinks", () => {
  assert.deepEqual(
    parseCliTargetInput("https://hollway.top/spaces/topics/%E8%81%8C%E5%9C%BA/%E6%8B%86%E8%A7%A3?fullscreen=1#sec"),
    { kind: "path", path: "/topics/职场/拆解" }
  );

  assert.deepEqual(parseCliTargetInput("/spaces/blog/hello-world"), {
    kind: "path",
    path: "/blog/hello-world"
  });

  assert.deepEqual(parseCliTargetInput("https://hollway.top/n/550e8400-e29b-41d4-a716-446655440000"), {
    kind: "node",
    nodeId: "550e8400-e29b-41d4-a716-446655440000"
  });

  assert.deepEqual(parseCliTargetInput("/n/550e8400-e29b-41d4-a716-446655440000"), {
    kind: "node",
    nodeId: "550e8400-e29b-41d4-a716-446655440000"
  });

  assert.deepEqual(parseCliTargetInput("/topics/认知成长/原文"), {
    kind: "path",
    path: "/topics/认知成长/原文"
  });
});

test("formatTreeLines deduplicates repeated parent titles and folds plain leaf children inline", () => {
  const tree: FsTreeNode[] = [
    {
      kind: "folder",
      id: "cat-1",
      name: "认知成长与生活方法",
      title: "认知成长与生活方法",
      path: "/topics/认知成长与生活方法",
      updatedAt: "2026-12-01T00:00:00.000Z",
      children: [
        {
          kind: "folder",
          id: "t-1",
          name: "其他-EarthOL传承卷梳理",
          title: "工程师的传承卷（EarthOLTransferProps）",
          path: "/topics/认知成长与生活方法/其他-EarthOL传承卷梳理",
          updatedAt: "2026-12-01T00:00:00.000Z",
          children: [
            {
              kind: "doc",
              id: "d-1",
              name: "拆解",
              title: "拆解 · 工程师的传承卷（EarthOLTransferProps）",
              path: "/topics/认知成长与生活方法/其他-EarthOL传承卷梳理/拆解",
              updatedAt: "2026-12-01T00:00:00.000Z",
              children: []
            },
            {
              kind: "doc",
              id: "d-2",
              name: "原文",
              title: "原文 · 工程师的传承卷（EarthOLTransferProps）",
              path: "/topics/认知成长与生活方法/其他-EarthOL传承卷梳理/原文",
              updatedAt: "2026-12-01T00:00:00.000Z",
              children: []
            }
          ]
        },
        {
          kind: "folder",
          id: "t-2",
          name: "抖音-枕头材质与枕高选购",
          title: "枕头怎么选，一条视频所有信息都说了",
          path: "/topics/认知成长与生活方法/抖音-枕头材质与枕高选购",
          updatedAt: "2026-12-01T00:00:00.000Z",
          children: [
            {
              kind: "doc",
              id: "d-3",
              name: "原文",
              title: "原文 · 枕头怎么选，一条视频所有信息都说了",
              path: "/topics/认知成长与生活方法/抖音-枕头材质与枕高选购/原文",
              updatedAt: "2026-12-01T00:00:00.000Z",
              children: []
            },
            {
              kind: "doc",
              id: "d-4",
              name: "校对稿",
              title: "校对稿 · 枕头怎么选，一条视频所有信息都说了",
              path: "/topics/认知成长与生活方法/抖音-枕头材质与枕高选购/校对稿",
              updatedAt: "2026-12-01T00:00:00.000Z",
              children: []
            }
          ]
        }
      ]
    }
  ];

  const compact = formatTreeLines(tree);
  assert.deepEqual(compact, [
    "└── 认知成长与生活方法/",
    "    ├── 其他-EarthOL传承卷梳理/  (工程师的传承卷（EarthOLTransferProps）)  [拆解, 原文]",
    "    └── 抖音-枕头材质与枕高选购/  (枕头怎么选，一条视频所有信息都说了)  [原文, 校对稿]"
  ]);

  // --full 保留逐行原始视图
  const full = formatTreeLines(tree, { full: true });
  assert.equal(full.length, 7);

  // 搜索结果标题去重
  assert.equal(
    compactHitTitle("/topics/认知成长/抖音-枕头/拆解", "拆解 · 枕头怎么选，一条视频所有信息都说了"),
    "枕头怎么选，一条视频所有信息都说了"
  );
});

test("normalizeStoredConfig and resolveEffectiveConfig isolate tokens across prod and local remotes", () => {
  // 旧版单环境 config.json 自动归档为 prod，并内置无 token 的 local 预设
  const normalized = normalizeStoredConfig({
    apiBaseUrl: "https://hollway.top/",
    token: "prod-jwt"
  });
  assert.equal(normalized.currentRemote, "prod");
  assert.equal(normalized.apiBaseUrl, "https://hollway.top");
  assert.equal(normalized.remotes.prod.token, "prod-jwt");
  assert.equal(normalized.remotes.local.apiBaseUrl, "http://127.0.0.1:3009");
  assert.equal(normalized.remotes.local.token, undefined);

  // -R local 时绝不泄露 prod 的 token
  const localView = resolveEffectiveConfig(normalized, "local");
  assert.equal(localView.apiBaseUrl, "http://127.0.0.1:3009");
  assert.equal(localView.token, undefined);
  assert.equal(localView.effectiveRemoteName, "local");

  // 切回 prod 仍持有原 token
  const prodView = resolveEffectiveConfig(normalized, "prod");
  assert.equal(prodView.apiBaseUrl, "https://hollway.top");
  assert.equal(prodView.token, "prod-jwt");
});
