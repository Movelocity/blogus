/**
 * 站点文案配置。
 *
 * 构建时（tsc + vite build）编译进 bundle，运行时不可改，改文案即改此文件。
 * 备案站名：伟康技术小站（分享编程技术学习记录与日常生活感悟）。
 */

export const siteConfig = {
  /** 站名（导航、页脚、页面标题） */
  name: "伟康技术小站",

  /** Hero 主标题：拆成两行，第二行高亮 */
  hero: {
    eyebrow: "博客",
    title: ["技术、阅读", "与日常记录"],
    lead: "这里收录技术、阅读与日常的文章。",
    /** 站点一句话简介（SEO、分享卡片；与 index.html 的 meta description 保持一致） */
    description: "收录技术、阅读与日常的文章。",
  },

  /** 主 CTA */
  cta: {
    label: "进入文章",
    to: "/posts",
  },

  /** 首页卡片：站内主题速览（纯事实，不含观点） */
  card: {
    topics: ["命令行与开发工具", "AI Agent", "架构与设计", "神经科学", "动画与文化"],
  },

  /** Collections 区块标题 */
  collections: {
    title: "内容分类",
    subtitle: "Topics",
    description: "按主题整理的文章。",
  },

  /** 导航链接（桌面端） */
  navLinks: [
    { name: "文章", to: "/blog" },
    { name: "时间线", to: "/archive" },
    { name: "日历", to: "/calendar" },
  ],

  /** 主题卡片（首页） */
  dimensions: [
    {
      label: "Dev",
      title: "命令行与开发工具",
      description: "CLI、编辑器与开发流程相关的文章。",
    },
    {
      label: "Agents",
      title: "AI Agent",
      description: "Agent 框架与相关实践的记录。",
    },
    {
      label: "Design",
      title: "架构与设计",
      description: "系统设计与架构相关的文章。",
    },
    {
      label: "Neuro",
      title: "神经科学",
      description: "阅读神经科学内容时的笔记。",
    },
    {
      label: "Culture",
      title: "动画与文化",
      description: "动画、书籍与文化相关的文章。",
    },
  ],

  /** 页脚 */
  footer: {
    blurb: "技术、阅读与日常的文章记录。",
    copyright: "伟康技术小站",
  },

  /** 文章页作者信息（展示在标题下方） */
  author: {
    name: "伟康",
    bio: "程序员，分享系统设计与技术生活的看法",
    avatarUrl: undefined as string | undefined,
  },
} as const;

export type SiteConfig = typeof siteConfig;
