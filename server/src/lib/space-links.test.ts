import assert from "node:assert/strict";
import test from "node:test";
import {
  buildRelativeVirtualPath,
  extractInternalLinkPaths,
  parseInternalSpaceLink,
  rewriteLexicalInternalLinks,
  rewriteMarkdownInternalLinks
} from "./space-links.js";

test("parseInternalSpaceLink handles virtual, web-encoded, and relative links", () => {
  const cur = "/topics/职场与组织管理/B站-降本与增效/原文";

  // 1. 相对同级路径
  const rel1 = parseInternalSpaceLink("./拆解", cur);
  assert.equal(rel1?.virtualPath, "/topics/职场与组织管理/B站-降本与增效/拆解");
  assert.equal(rel1?.style, "relative");

  // 2. 省略 ./ 的同级路径与上级路径
  const rel2 = parseInternalSpaceLink("../B站-越级汇报/原文#section-1", cur);
  assert.equal(rel2?.virtualPath, "/topics/职场与组织管理/B站-越级汇报/原文");
  assert.equal(rel2?.suffix, "#section-1");

  // 3. 虚拟绝对路径
  const virt = parseInternalSpaceLink("/topics/AI工具与开发实操/公众号-许愿式编程的手感验收/原文", cur);
  assert.equal(virt?.virtualPath, "/topics/AI工具与开发实操/公众号-许愿式编程的手感验收/原文");
  assert.equal(virt?.style, "virtual");

  // 4. 兼容旧版 /spaces/ 百分号编码路径
  const encoded = "/spaces/topics/%E8%81%8C%E5%9C%BA%E4%B8%8E%E7%BB%84%E7%BB%87%E7%AE%A1%E7%90%86/B%E7%AB%99-%E9%99%8D%E6%9C%AC%E4%B8%8E%E5%A2%9E%E6%95%88/%E6%8B%86%E8%A7%A3";
  const web = parseInternalSpaceLink(encoded);
  assert.equal(web?.virtualPath, "/topics/职场与组织管理/B站-降本与增效/拆解");
  assert.equal(web?.style, "web");

  // 5. 排除系统路由、外链与纯锚点
  assert.equal(parseInternalSpaceLink("https://bilibili.com/video/BV123", cur), null);
  assert.equal(parseInternalSpaceLink("/posts", cur), null);
  assert.equal(parseInternalSpaceLink("/api/assets/123/raw", cur), null);
  assert.equal(parseInternalSpaceLink("#heading", cur), null);
});

test("extractInternalLinkPaths skips code blocks, inline code, and images", () => {
  const md = [
    "导读：[拆解](./拆解) 与 [总索引](/topics/index) 以及 [带空格](</topics/认知成长与生活方法/生活 杂记>)",
    "行内代码不应解析：`[假链接](/topics/fake/doc)`，图片不应计入：![封面](/topics/fake/img)",
    "```markdown",
    "[代码块内链接](/topics/codeblock/ignored)",
    "```"
  ].join("\n");

  const paths = extractInternalLinkPaths(md, "/topics/职场与组织管理/B站-降本与增效/原文");
  assert.deepEqual(paths, [
    "/topics/职场与组织管理/B站-降本与增效/拆解",
    "/topics/index",
    "/topics/认知成长与生活方法/生活 杂记"
  ]);
});

test("rewriteMarkdownInternalLinks updates incoming links and preserves sibling relative links on folder move", () => {
  // 场景 A：话题目录从 W49 移入分类目录，索引文档（未动）中的绝对链接自动重写
  const indexMd = "- ★ **[「降本」真能「增效」吗？](/spaces/topics/2026-W49/B%E7%AB%99-%E9%99%8D%E6%9C%AC%E4%B8%8E%E5%A2%9E%E6%95%88/%E6%8B%86%E8%A7%A3#top)**";
  const resIndex = rewriteMarkdownInternalLinks(indexMd, {
    oldDocPath: "/topics/index",
    newDocPath: "/topics/index",
    resolveMovedTargetPath: (p) =>
      p === "/topics/2026-W49/B站-降本与增效/拆解"
        ? "/topics/职场与组织管理/B站-降本与增效/拆解"
        : p
  });
  assert.equal(resIndex.changed, true);
  assert.equal(
    resIndex.content,
    "- ★ **[「降本」真能「增效」吗？](/topics/职场与组织管理/B站-降本与增效/拆解#top)**"
  );

  // 场景 B：同一话题目录整体跨空间迁往 /blog，内部兄弟文档之间的 `./拆解` 保持不变，而指向原空间外部话题的相对链接自动转为虚拟绝对路径
  const docMd = "详见 [本篇拆解](./拆解) 以及同类的 [越级汇报](../B站-越级汇报/原文)。";
  const resMovedDoc = rewriteMarkdownInternalLinks(docMd, {
    oldDocPath: "/topics/职场与组织管理/B站-降本与增效/原文",
    newDocPath: "/blog/B站-降本与增效/原文",
    resolveMovedTargetPath: (p) => {
      if (p.startsWith("/topics/职场与组织管理/B站-降本与增效/")) {
        return p.replace("/topics/职场与组织管理/", "/blog/");
      }
      return p;
    }
  });
  assert.equal(resMovedDoc.changed, true);
  assert.equal(
    resMovedDoc.content,
    "详见 [本篇拆解](./拆解) 以及同类的 [越级汇报](/topics/职场与组织管理/B站-越级汇报/原文)。"
  );
});

test("rewriteLexicalInternalLinks updates link URLs inside serialized Lexical state", () => {
  const rich = {
    root: {
      type: "root",
      children: [
        {
          type: "paragraph",
          children: [
            {
              type: "link",
              url: "/topics/old-cat/doc-a",
              children: [{ type: "text", text: "Doc A" }]
            }
          ]
        }
      ]
    }
  };

  const out = rewriteLexicalInternalLinks(rich, {
    oldDocPath: "/topics/index",
    newDocPath: "/topics/index",
    resolveMovedTargetPath: (p) => (p === "/topics/old-cat/doc-a" ? "/blog/doc-a" : p)
  });

  assert.equal(out.changed, true);
  const linkUrl = ((out.richContent as { root: { children: Array<{ children: Array<{ url: string }> }> } }).root.children[0].children[0]).url;
  assert.equal(linkUrl, "/blog/doc-a");
  assert.equal(buildRelativeVirtualPath("/topics/a/b/原文", "/topics/a/c/原文"), "../c/原文");
});
