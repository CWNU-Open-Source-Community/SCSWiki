---
title: 行署校区三维地图
description: 可旋转、缩放和点选建筑的行署校区非官方三维白模
category: start
audience:
  - 本科新生
  - 行署校区学生
content_type: experience
status: active
maintainers:
  - SCSWiki 维护组
sources:
  - name: OpenStreetMap contributors
    url: https://www.openstreetmap.org/copyright
  - name: 西华师范大学行署校区三维全景漫游
    url: https://www.cwnu.edu.cn/qjxy/bh/index.html
---

<ContentMeta />

# 行署校区三维地图

拖动地图旋转视角，用滚轮或双指缩放。点选建筑可查看名称。

<ClientOnly>
  <XingshuCampusMap />

<template #fallback>

<p>三维地图需要在浏览器中加载，请稍候。</p>
</template>
</ClientOnly>

## 使用前请注意

这份三维白模由学生整理，供熟悉校园布局使用。部分建筑的名称、用途、外形、高度和现状仍待核验。实际通行和应急疏散请遵循现场标识和学校通知。

建筑名称显示在选择器和信息面板中。道路和地面主要依据 OpenStreetMap 矢量数据绘制，贡献者署名见地图下方。参考原图默认关闭，仅供目视比对。模型不包含全景图片、校徽或个人信息。

## 模型范围

地图采用宣纸水墨风格，包含 42 栋可点选的建筑、校内与外围道路、运动场、水体和校园地面。

如果发现建筑缺失、名称错误或位置明显偏差，欢迎通过页面底部的 GitHub 编辑入口提交修正。
