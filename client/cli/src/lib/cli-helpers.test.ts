import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { FsTreeNode } from "@blogus/shared";
import {
  rewriteHtmlLocalAssets,
  rewriteMarkdownLocalFiles,
  scanHtmlLocalAssets,
  scanMarkdownLocalFiles
} from "./bundle-refs.js";
import { normalizeStoredConfig, resolveEffectiveConfig } from "./config.js";
import { compactHitTitle, formatTreeLines } from "./format-tree.js";
import { parseMarkdownFrontmatter } from "./frontmatter.js";
import { guessMimeType } from "./mime.js";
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

test("guessMimeType covers HTML, WebP, JS modules, CSS, and fonts", () => {
  assert.equal(guessMimeType("galactic-coordinates.html"), "text/html");
  assert.equal(guessMimeType("star-plate.webp"), "image/webp");
  assert.equal(guessMimeType("engine.mjs"), "text/javascript");
  assert.equal(guessMimeType("Geist.woff2"), "font/woff2");
});

test("parseMarkdownFrontmatter parses cat --frontmatter output and multi-line YAML tags", () => {
  const md = [
    "---",
    'title: "人类怎么知道自己在银河系中的坐标？"',
    'path: "/blog/1qcba5/7cveyw"',
    'tags: ["天文学", "银河系", "WebGL"]',
    'excerpt: "四把天体测量标尺与三维交互星盘"',
    "cover: ./images/preview.webp",
    "---",
    "# 正文标题",
    "",
    "正文段落。"
  ].join("\n");

  const parsed = parseMarkdownFrontmatter(md);
  assert.equal(parsed.hasFrontmatter, true);
  assert.equal(parsed.attributes.title, "人类怎么知道自己在银河系中的坐标？");
  assert.equal(parsed.attributes.path, "/blog/1qcba5/7cveyw");
  assert.deepEqual(parsed.attributes.tags, ["天文学", "银河系", "WebGL"]);
  assert.equal(parsed.attributes.excerpt, "四把天体测量标尺与三维交互星盘");
  assert.equal(parsed.attributes.cover, "./images/preview.webp");
  assert.equal(parsed.body, "# 正文标题\n\n正文段落。");

  const multiLineTags = parseMarkdownFrontmatter("---\ntitle: Demo\ntags:\n  - 物理\n  - 科普\n---\nHello");
  assert.deepEqual(multiLineTags.attributes.tags, ["物理", "科普"]);
  assert.equal(multiLineTags.body, "Hello");
});

test("bundle-refs scans and rewrites local Markdown images, companion HTML (?fullscreen=1), and HTML internal assets while skipping code spans", async () => {
  const dir = await mkdtemp(join(tmpdir(), "blogus-bundle-test-"));
  try {
    await mkdir(join(dir, "images"), { recursive: true });
    await writeFile(join(dir, "images", "dust.jpg"), "jpg-bytes");
    await writeFile(join(dir, "images", "plate.webp"), "webp-bytes");

    const htmlPath = join(dir, "demo.html");
    const rawHtml = [
      "<!doctype html>",
      '<img src="./images/dust.jpg" alt="dust" />',
      "<script>",
      'const IMG = { plate: "./images/plate.webp" };',
      "</script>"
    ].join("\n");
    await writeFile(htmlPath, rawHtml);

    const mdPath = join(dir, "post.md");
    const rawMd = [
      "打开 [全屏交互星盘](./demo.html?fullscreen=1) 或阅读 [同目录拆解](./拆解)。",
      "",
      "![银河暗尘埃](./images/dust.jpg)",
      "",
      "代码块示例不应被替换：`![跳过](./images/dust.jpg)`",
      "```markdown",
      "[跳过代码块](./demo.html?fullscreen=1)",
      "```"
    ].join("\n");
    await writeFile(mdPath, rawMd);

    const mdRefs = scanMarkdownLocalFiles(rawMd, mdPath, dir);
    assert.deepEqual(
      mdRefs.map((r) => ({ relKey: r.relKey, suffix: r.suffix })),
      [
        { relKey: "demo.html", suffix: "?fullscreen=1" },
        { relKey: "images/dust.jpg", suffix: "" }
      ]
    );

    const htmlRefs = scanHtmlLocalAssets(rawHtml, htmlPath, dir);
    assert.deepEqual(
      htmlRefs.map((r) => r.relKey),
      ["images/dust.jpg", "images/plate.webp"]
    );

    const rewrittenHtml = rewriteHtmlLocalAssets(
      rawHtml,
      new Map([
        ["./images/dust.jpg", "https://hollway.top/api/assets/id-dust/raw"],
        ["./images/plate.webp", "https://hollway.top/api/assets/id-plate/raw"]
      ])
    );
    assert.ok(rewrittenHtml.includes('src="https://hollway.top/api/assets/id-dust/raw"'));
    assert.ok(rewrittenHtml.includes('plate: "https://hollway.top/api/assets/id-plate/raw"'));

    const rewrittenMd = rewriteMarkdownLocalFiles(
      rawMd,
      new Map([
        ["./demo.html?fullscreen=1", "/blog/1qcba5/jqrn7q?fullscreen=1"],
        ["./images/dust.jpg", "/api/assets/id-dust/raw"]
      ])
    );
    assert.ok(rewrittenMd.includes("[全屏交互星盘](/blog/1qcba5/jqrn7q?fullscreen=1)"));
    assert.ok(rewrittenMd.includes("![银河暗尘埃](/api/assets/id-dust/raw)"));
    // Extensionless internal Blogus doc links and code blocks remain untouched
    assert.ok(rewrittenMd.includes("[同目录拆解](./拆解)"));
    assert.ok(rewrittenMd.includes("`![跳过](./images/dust.jpg)`"));
    assert.ok(rewrittenMd.includes("[跳过代码块](./demo.html?fullscreen=1)"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
