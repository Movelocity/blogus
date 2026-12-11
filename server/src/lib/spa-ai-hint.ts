export interface SpaApiHint {
  apiEndpoint: string;
  extraEndpoint?: string;
  instructions: string;
}

function safeDecodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeHtmlComment(text: string): string {
  return text.replace(/--/g, "- -").replace(/>/g, "&gt;");
}

/**
 * 根据请求路径生成面向 AI/无 JS 客户端的 API 访问提示。
 */
export function buildSpaApiHint(rawUrl: string): SpaApiHint {
  const pathname = (rawUrl.split(/[?#]/, 1)[0] || "/").trim() || "/";
  const segments = pathname
    .split("/")
    .filter(Boolean)
    .map(safeDecodeSegment);

  if (segments[0] === "spaces" && segments[1]) {
    const spaceSlug = segments[1];
    const encodedSlug = encodeURIComponent(spaceSlug);
    const treeEndpoint = `/api/spaces/${encodedSlug}/tree`;
    const rest = segments.slice(2);

    if (rest.length > 0) {
      const virtualSubPath = `/${rest.join("/")}`;
      const resolveEndpoint = `/api/spaces/${encodedSlug}/resolve?path=${encodeURIComponent(virtualSubPath)}`;
      return {
        apiEndpoint: resolveEndpoint,
        extraEndpoint: treeEndpoint,
        instructions:
          `This page is an SPA. Without JavaScript, fetch the document or folder directly via ` +
          `GET ${resolveEndpoint} (JSON; read \`document.content\` for Markdown and \`document.title\` for title, ` +
          `or \`children\` for folder items). Space tree: GET ${treeEndpoint}.`
      };
    }

    const rootEndpoint = `/api/spaces/${encodedSlug}/resolve`;
    return {
      apiEndpoint: rootEndpoint,
      extraEndpoint: treeEndpoint,
      instructions:
        `This page is an SPA. Without JavaScript, fetch the space root via GET ${rootEndpoint} ` +
        `or the full directory tree via GET ${treeEndpoint}.`
    };
  }

  if (segments[0] === "n" && segments[1]) {
    const locateEndpoint = `/api/nodes/${encodeURIComponent(segments[1])}/locate`;
    return {
      apiEndpoint: locateEndpoint,
      instructions:
        `This page is an SPA. Without JavaScript, locate the node via GET ${locateEndpoint} ` +
        `to obtain its \`space.slug\` and \`path\`, then fetch content via GET /api/spaces/<slug>/resolve?path=<subpath>.`
    };
  }

  if (segments[0] === "posts") {
    return {
      apiEndpoint: "/api/public/documents",
      instructions:
        "This page is an SPA. Without JavaScript, list public articles via GET /api/public/documents (supports ?q=, ?tag=, ?space=)."
    };
  }

  if (segments[0] === "notes") {
    return {
      apiEndpoint: "/api/notes",
      instructions: "This page is an SPA. Without JavaScript, list public notes via GET /api/notes."
    };
  }

  if (segments[0] === "timeline") {
    return {
      apiEndpoint: "/api/public/calendar",
      instructions:
        "This page is an SPA. Without JavaScript, query the document timeline via GET /api/public/calendar?year=YYYY&month=M."
    };
  }

  return {
    apiEndpoint: "/api/public/documents",
    instructions:
      "This site is an SPA. Without JavaScript, use public JSON APIs: GET /api/public/documents (list articles), " +
      "GET /api/spaces/<slug>/tree (browse space tree), or GET /api/spaces/<slug>/resolve?path=/<subpath> (read Markdown via `document.content`)."
  };
}

/**
 * 在 SPA index.html 中注入机器可读的 API 发现标签与 <noscript> 指引。
 */
export function injectAiApiHintIntoHtml(html: string, rawUrl: string): string {
  const hint = buildSpaApiHint(rawUrl);
  const headTags = [
    `  <link rel="alternate" type="application/json" href="${escapeHtml(hint.apiEndpoint)}" />`,
    `  <meta name="ai-api-endpoint" content="${escapeHtml(hint.apiEndpoint)}" />`,
    ...(hint.extraEndpoint
      ? [`  <meta name="ai-api-tree" content="${escapeHtml(hint.extraEndpoint)}" />`]
      : []),
    `  <meta name="ai-api-instructions" content="${escapeHtml(hint.instructions)}" />`
  ].join("\n");

  const bodyHint = [
    `<!-- AI_ACCESS_HINT: ${escapeHtmlComment(hint.instructions)} -->`,
    `<noscript data-ai-hint="true">${escapeHtml(hint.instructions)}</noscript>`
  ].join("\n");

  let result = html;
  if (result.includes("</head>")) {
    result = result.replace("</head>", `${headTags}\n</head>`);
  }
  if (result.includes("</body>")) {
    result = result.replace("</body>", `${bodyHint}\n</body>`);
  }
  return result;
}
