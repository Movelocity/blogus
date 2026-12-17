# `blogus-cli` 命令速查

默认建议显式携带 `-R prod`（指向 `https://hollway.top`），避免误操作本地开发环境。

## 1. 查找与读取（节省上下文优先）

- **直接读取网页 URL 或短链**（`cat`、`stat`、`ls`、`tree`、`links`、`get` 均原生支持）：
  ```bash
  blogus-cli -R prod cat "https://hollway.top/spaces/blog/92d4ko/85oixd"
  blogus-cli -R prod cat "https://hollway.top/n/<nodeId>"
  blogus-cli -R prod cat /topics/<dirSlug>/<docSlug> --frontmatter
  ```
- **关键词 / 标签 / 最近更新检索**（优先用 `search`，不要拉全量 `tree --json`）：
  ```bash
  blogus-cli -R prod search 关键词1 关键词2
  blogus-cli -R prod search 枕头 -p /topics --tag 睡眠
  blogus-cli -R prod search -p /saved -n 10
  ```
- **浏览目录树与检索**：
  ```bash
  blogus-cli -R prod tree /topics -d 2
  blogus-cli -R prod ls /saved
  blogus-cli -R prod ls /blog/<dirSlug>
  blogus-cli -R prod ls /blog/<dirSlug>/assets
  ```
- **元信息、双向关联与断链巡检**：
  ```bash
  blogus-cli -R prod stat /topics/<dirSlug>/<docSlug>
  blogus-cli -R prod links /topics/<dirSlug>/<docSlug>
  blogus-cli -R prod links /topics --check
  ```

## 2. 新建与更新（6 位 base36 模型）

- **新建文件夹**：
  ```bash
  blogus-cli -R prod mkdir --in /topics -t "目录显示名"
  blogus-cli -R prod mkdir --in /topics/<parentSlug> -t "子目录显示名"
  ```
- **新建文档（自动生成 6 位 base36 slug）**：
  ```bash
  blogus-cli -R prod write --in /topics/<dirSlug> -f ./local.md -t "文档标题" --tags "标签1,标签2" -e "一句话摘要"
  cat <<'EOF' | blogus-cli -R prod write --in /saved/<dirSlug> -t "文档标题"
  # 正文
  EOF
  ```
- **更新已有文档**（先 `cat` 确认原文再覆盖；`cat --frontmatter` 导出的文件可直接传给 `write -f` 原地更新）：
  ```bash
  blogus-cli -R prod write /saved/<dirSlug>/<docSlug> -f ./updated.md
  ```
- **上传文章配图至 `assets/` 子目录**（`put <imgFile> --in <dir>` 会自动放入 `<dir>/assets/`，加 `-c` 自动转 WebP）：
  ```bash
  blogus-cli -R prod put ./diagram.png --in /blog/<dirSlug> -c
  ```
- **一键打包发布「文章 + 本地配图 + 配套 HTML 演示页」**（本地全写普通相对路径 `./images/...` 与 `./demo.html?fullscreen=1`，自动压缩配图放入对应目录 `assets/`、重写 HTML 内置图床 URL、生成 `.blogus-publish.json` 支持幂等增量重发）：
  ```bash
  blogus-cli -R prod publish ./post.md --in /blog/<dirSlug> --dry-run
  blogus-cli -R prod publish ./post.md --in /blog/<dirSlug>
  ```

## 3. 移动与删除

- **移动节点**（支持同空间整理与跨空间迁移；迁入 `/blog` 会变为公开，操作前需提醒用户）：
  ```bash
  blogus-cli -R prod mv /topics/<nodeSlug> /blog/<targetDirSlug>
  ```
- **删除节点**（执行删除前必须先向用户确认目标路径与是否包含子节点）：
  ```bash
  blogus-cli -R prod rm /topics/<nodeSlug>
  blogus-cli -R prod rm /topics/<dirSlug> -r
  ```
