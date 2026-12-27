---
title: Web前端程序设计资料
description: Web前端程序设计课程相关学习资料整理
category: materials
audience:
  - 学生
content_type: experience
status: active
maintainers:
  - SCSWiki 维护组
sources: []
---

<ContentMeta />

# Web前端程序设计资料

本课程资料与“Java Web应用开发”分开维护。

## 资料目录

<MaterialResourceList course="web-frontend" />

::: details 贡献这门课的资料

## 维护方式

每门课程使用一页内容和一个附件目录；常规课程文件放在 `docs/public/materials/web-frontend/`，超大压缩包通过 `https://files.scswiki.com/public/materials/web-frontend/` 托管：

```text
docs/materials/web-frontend.md
docs/public/materials/web-frontend/
https://files.scswiki.com/public/materials/web-frontend/
```

资料清单统一维护在：

```text
docs/.vitepress/materials.ts
```

每门课按分类维护。常用分类包括：

- 知识点笔记：章节笔记、复习提纲、知识点清单。
- 实验资料：实验环境、实验说明、调试记录。
- 试题资料：试卷、练习题和答案。试卷与答案应放在同一个资料组里。

新增资料时，先把文件放到对应课程目录，再在 `courseMaterials` 中增加一条记录

只有 PDF 支持在线预览。DOCX、PPTX、XLSX、ZIP 等格式可以上传，但页面只提供下载。

## 上传前检查

- 不包含姓名、学号、手机号、班级群号等个人信息。
- 不包含未授权教材扫描件、教师课件原文件或未公开试卷。
- 不包含课程平台、教务系统、班级群等内部链接。
- 文件名使用英文小写短横线，便于长期维护。

:::
