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
    eyebrow: "技术生活新纪元",
    title: ["光与代码，", "塑成日常"],
    lead:
      "围绕系统设计、工程实践与工具选型展开写作，关注架构取舍与长期可维护性，也记录技术之外的生活思考。",
    secondary:
      "独立项目与系统设计是入口；真正想传递的，是一种看待代码的方式：长期主义、少即是多，让工具像光一样安静塑形，而不是争夺注意力。",
    /** 站点一句话简介（SEO、分享卡片；与 index.html 的 meta description 保持一致） */
    description:
      "伟康技术小站，分享系统设计、工程实践与工具选型的长期思考，关注架构取舍与长期可维护性，并探索技术与日常生活的平衡。",
  },

  /** 主 CTA */
  cta: {
    label: "进入文章",
    to: "/posts",
  },

  /** Collections 区块标题 */
  collections: {
    title: "五个维度，一种语法",
    subtitle: "理念与实践",
    description:
      "不是教程堆砌，而是让工具退居幕后，只留下架构判断、工程节奏与生活质地之间的默契。",
  },

  /** 导航链接（桌面端） */
  navLinks: [
    { name: "文章", to: "/blog" },
    { name: "时间线", to: "/archive" },
    { name: "日历", to: "/calendar" },
  ],

  /** 五个写作维度（首页卡片） */
  dimensions: [
    {
      label: "Architecture",
      title: "系统与架构",
      description: "复杂度的边界、服务的拆分与演进——分享那些愿意慢下来的设计判断。",
    },
    {
      label: "Craft",
      title: "工程秩序",
      description: "命名、模块与协作习惯构成看不见的底座；秩序本身，就是一种工程美学。",
    },
    {
      label: "Tools",
      title: "工具哲学",
      description: "编辑器、CLI 与自托管不是炫技清单，而是延伸意志、缩短距离的外骨骼。",
    },
    {
      label: "Sources",
      title: "思想源头",
      description: "书页与长文里借来的视角，反哺日常里的架构决策与产品取舍。",
    },
    {
      label: "Evolution",
      title: "演进脉络",
      description: "理念随项目迭代而变；回看的不是流水账，而是思路如何一步步成形。",
    },
  ],

  /** 页脚 */
  footer: {
    blurb: "系统设计、工程实践与工具选型的长期记录，面向关注技术质量的读者。",
    copyright: "伟康技术小站 · 技术理念与生活质感",
  },

  /** 文章页作者信息（展示在标题下方） */
  author: {
    name: "伟康",
    bio: "程序员，分享系统设计与技术生活的看法",
    avatarUrl: undefined as string | undefined,
  },
} as const;

export type SiteConfig = typeof siteConfig;
