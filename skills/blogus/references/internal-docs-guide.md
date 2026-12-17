# 内部文档（`/saved`）沉淀指南

将对话中验证有效的开发流程、排障结论、运维步骤或项目规范沉淀到私有空间 `/saved`（界面显示名：`内部文档` / `内部资料`）。

## 1. 先查重与巡检

```bash
bash ~/.agents/skills/blogus/scripts/check-remote.sh /saved
blogus-cli -R prod search <关键词> -p /saved
```

## 2. 目录归位与命名原则

1. **只分一级目录，禁止过度分层**
   - 结构固定为两级：`/saved/<一级目录编码>/<文档编码>`。
   - **优先复用现有一级目录**（如 `/saved/4gzypf`（SWClaw）、`/saved/zxlvdq`（Work）等，先从 `check-remote.sh /saved` 输出查看）。确实不属于任何现有目录时，再在 `/saved` 下新建一级目录：
     ```bash
     blogus-cli -R prod mkdir --in /saved -t "<清晰的一级分类名>"
     ```
2. **展示标题（`--title`）必须高信息量、自解释**
   - 严禁使用 `note`、`collect`、`temp`、`记录`、`开发记录`、`工作文档`、`便捷指令` 等随意标题。
   - 标题应点明「对象 + 场景/故障现象 + 方案」，例如：`SWClaw 多会话并发 thread not found 诊断与修复`。

## 3. 正文提炼要求

只保留可复用干货，不写寒暄或过程废话：
- **适用场景 / 问题现象**：1~3 句说明解决什么问题，或附上精确报错特征。
- **前置条件与环境**：仓库路径、服务名、端口、权限前提。
- **标准操作步骤 / 命令**：可直接复制执行的命令、关键配置与文件路径。
- **已验证的踩坑点与判据**：为何踩坑及如何验证生效。
- **凭证脱敏**：严禁直接写入明文密码、API Key、Cookie 或私钥，改用环境变量名或说明存放位置。

## 4. 使用封装脚本写入或更新

- **新建文档**（自动分配 6 位 base36 slug 并校验一级目录结构）：
  ```bash
  cat <<'EOF' | ~/.agents/skills/blogus/scripts/save-doc.sh \
    --dir "/saved/<一级目录编码>" \
    --title "<信息量充足的展示标题>" \
    --tags "标签1,标签2" \
    --excerpt "一句话核心结论或用途"
  ## 适用场景

  ...
  EOF
  ```
- **更新已有文档**：先用 `blogus-cli -R prod cat "/saved/<一级目录编码>/<文档编码>"` 阅读原文，增量合并后传入 `--path` 与 `--overwrite`：
  ```bash
  cat <<'EOF' | ~/.agents/skills/blogus/scripts/save-doc.sh \
    --path "/saved/<一级目录编码>/<文档编码>" \
    --overwrite \
    --title "<展示标题>"
  ...
  EOF
  ```
- **完成后反馈**：将脚本输出的文档路径与网页 URL 一并告知用户。
