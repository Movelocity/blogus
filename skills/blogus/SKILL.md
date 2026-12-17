---
name: blogus
description: >-
  Blogus 全空间协作通用入口：通过 blogus-cli 读取、搜索、上传、新建与整理 Blogus 文档及附件
  （覆盖 /topics 话题库、/saved 内部文档/内部资料、/blog 公开博客等全部空间）。
  当用户提到 Blogus、blogus-cli、话题库、内部文档、内部资料、saved/topics/blog 空间，
  或需要读取 Blogus 链接/短链、沉淀技术经验、归档文章时使用。
---

# Blogus 全空间协作技能

通过本机 `blogus-cli` 与线上 Blogus（`https://hollway.top`）交互，支持跨空间检索阅读、新建文档/目录、上传附件与目录整理。

## 1. 强制前置检查

在执行任何读写操作前，先确认 `blogus-cli` 指向线上 `prod`（`https://hollway.top`）且登录态有效：

```bash
bash ~/.agents/skills/blogus/scripts/check-remote.sh
```

- 可选传入空间参数（如 `check-remote.sh /saved` 或 `check-remote.sh /topics`）同时列出该空间一级目录。
- 若报未登录或 401/403，停止写入并告知用户在本机终端执行 `blogus-cli -R prod login` 完成浏览器授权（禁止让用户在对话中粘贴 token，也不要读取或打印 `~/.blogus-cli/config.json`）。

---

## 2. 路径与命名核心规范（6 位 base36）

Blogus 各层级的 URL 路径段统一由服务端生成 **6 位 base36 随机编码**（`[0-9a-z]{6}`），中文展示名称通过 `-t / --title` 单独指定：

- **新建目录 / 文档 / 附件**：使用 `--in <parentPath>` 让服务端自动生成 6 位 base36 编码，**禁止自行拼接中文路径段**：
  ```bash
  # 新建文件夹
  blogus-cli -R prod mkdir --in /saved -t "目录显示名"

  # 新建文档（stdin 或 -f 文件；-f 自动解析顶部 YAML Frontmatter）
  cat doc.md | blogus-cli -R prod write --in /saved/<dirSlug> -t "文档展示标题"

  # 上传单张配图至对应文章目录的 assets/ 子目录下（自动转 WebP 压缩、正常可浏览；加 --direct 可直传同级）
  blogus-cli -R prod put ./diagram.png --in /saved/<dirSlug> -c

  # 上传需挂载在当前目录树中的独立文件（如 .html / .pdf / .csv）
  blogus-cli -R prod put ./demo.html --in /saved/<dirSlug> -t "交互演示页"

  # 一键打包发布「文章 + 本地相对配图 + 配套独立 HTML 演示页」（自动压缩配图并归入对应目录 assets/，重跑增量更新）
  blogus-cli -R prod publish ./post.md --in /blog/<dirSlug>
  ```
- **读取 / 更新已有节点**：先用 `tree`、`ls` 或 `search` 查出真实路径（或直接传入网页 URL / `/n/<nodeId>` 短链）：
  ```bash
  blogus-cli -R prod cat "https://hollway.top/spaces/blog/92d4ko/85oixd"
  cat updated.md | blogus-cli -R prod write /saved/<dirSlug>/<docSlug> -t "文档展示标题"
  ```

---

## 3. 按场景读取详细指南（`references/`）

根据当前任务类型，按需读取对应的参考文档后再执行：

| 场景 | 参考文档 | 说明 |
| :--- | :--- | :--- |
| **命令参数与检索语法** | [references/cli-reference.md](./references/cli-reference.md) | `search`、`tree`、`cat`、`write`、`put`、`mv`、`rm`、`links` 全命令与省上下文技巧 |
| **沉淀技术经验 / 排障到 `/saved`** | [references/internal-docs-guide.md](./references/internal-docs-guide.md) | 一级目录归位、干货提炼结构、凭证脱敏与 `save-doc.sh` 封装用法 |
| **整理或上传话题到 `/topics`** | [references/topics-guide.md](./references/topics-guide.md) | 9 大主题分类、`inbox` 约定、单话题内部子文档结构与跨空间发布约束 |
