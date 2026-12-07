# 博客维护与发布

本站仍是 Jekyll 静态站点，保留 GitHub Pages 和现有文章地址，不需要数据库。首页与目录由 Markdown 和 YAML 自动生成，发布操作在仓库中完成。

`Gemfile` 直接声明站点使用的依赖；原 TeXt 模板的示例、截图、旧组件、主题打包和开发脚本已清理。项目目录说明见 [README.md](README.md) 与 [BLOG_ARCHITECTURE.md](BLOG_ARCHITECTURE.md)。

## 发布文章

在 `_posts/` 新建 `YYYY-MM-DD-标题.md`：

```yaml
---
layout: article
title: 文章标题
tags: [漫谈Flash]
description: 一两句话介绍这篇文章，用于首页摘要与搜索结果。
---

正文使用 Markdown。

## 一个小节

继续书写……
```

可使用已有的 `漫谈Flash`、`随感` 标签，也可添加新标签。目录筛选会自动更新。正文中的标题会生成文章目录。标题、摘要与正文都进入全站搜索，文章列表的搜索则匹配标题和摘要。图片建议放入 `assets/images/posts/`，使用 `{{ '/assets/images/posts/example.jpg' | relative_url }}` 引用。

## 添加游戏

1. 在 `swf/games/游戏标识/` 放入 `.swf` 文件、缩略图和 `index.md`。
2. 在 `_data/games.yml` 中添加一条记录。路径大小写须与真实文件一致。

```yaml
- id: example
  title: 游戏中文名
  original_title: Original Game Title
  tags: [益智, 冒险]
  language: 汉化版
  translated: true
  author: 原作者
  swf: /swf/games/example/game.swf
  cover: /swf/games/example/thumbnail.jpg
  source: https://example.com/original-game
  description: 一句简洁的游戏介绍。
```

游戏可同时使用多个标签；至少选择一个。当前标签为动作、益智、体育、射击、冒险、养成、策略、敏捷、休闲、经营，统一维护在 `_data/game_tags.yml`。游戏档案馆支持按标签筛选，并可叠加搜索、中文名／英文名／作者排序；筛选后重新从第一页展示。本地编辑器也支持标签勾选与筛选。

游戏的 `index.md`：

```yaml
---
layout: game
title: 游戏中文名
game_id: example
permalink: /swf/games/example/
---

## 游戏介绍

在这里介绍游戏。

## 操作说明

- 方向键：移动
```

`translated: true` 表示汉化版本，游戏卡片和详情使用 `language` 展示语言；原版请填写 `false` 和 `language: 原版`。不要将未验证的版本标记成汉化。新增游戏上线前，需实测菜单、字体、音频和主要关卡；播放器加载成功不代表所有游戏功能兼容。

## 播放器

采用固定版本 Ruffle 0.6.0，点击「开始游戏」后才下载模拟器，避免首页加载大型 WASM。优先使用 jsDelivr，失败时尝试同版本 unpkg。模拟器依赖外部网络；SWF 与封面由本站托管。需要离线或减少 CDN 依赖时，可将官方 Web 自托管包完整放入 `assets/ruffle/`，并修改 `_layouts/game.html` 的 `data-ruffle-src` 与 `assets/js/ruffle-loader.js` 的备用地址。不要只复制 `ruffle.js`，其配套 WASM 和 JS 块也必须存在。

参考：[Ruffle 官方文档](https://ruffle.rs/js-docs/master/interfaces/Player.PlayerV1.html)。默认关闭 SWF 对页面的脚本访问，原作外链由模拟器确认后打开。全屏、重开和下载均位于播放器下方。多数原作需要电脑键盘，移动端采用响应式布局，不伪造触屏控制。

已知限制：当前《大劫案 2》文件在本地启动后显示 AddictingGames 原站限制。因此已通过 `play_status` 和 `play_note` 在卡片、详情页标明，不将文件成功加载视为可玩证明。更换为可在本站运行的合法授权版本并实测后，再修改这两个字段。其他游戏若出现兼容问题，也可用相同字段说明。

## 本地构建与 GitHub Pages

安装 Ruby 3.3 与 Bundler 后，在仓库目录运行（Windows 使用带 Devkit 的 RubyInstaller）：

```sh
bundle install
bundle exec jekyll serve
```

访问终端提示的本地地址。正式构建：

```sh
bundle exec jekyll build
```

构建后可运行 `python tools/check-site.py _site`，检查搜索索引以及页面内的站内链接、封面和 SWF 路径。

项目子路径可用 `bundle exec jekyll build --baseurl /preview` 验证。新增页面链接、封面与 SWF 引用都应使用 `relative_url`。

仓库现有 `.github/workflows/jekyll.yml` 监听 `master` 分支推送，使用 Ruby 3.3 构建，并在上传前检查站内链接及搜索索引。GitHub 仓库的 Settings → Pages → Build and deployment 应选择 GitHub Actions。将改动提交并推送至 `master` 后，由该工作流构建和发布。本次界面修改本身不执行推送。

## 界面与交流

- 公共布局：`_layouts/studio.html`；样式：`assets/css/studio.css`。
- 首页：`index.html`；文章归档：`archive.html`；游戏数据：`_data/games.yml`。
- 配色支持浅色、深色与首次访问时跟随系统，手动选择保存在本地浏览器。
- 全站搜索支持 `Ctrl/Cmd + K`，使用静态 `search.json`，不调用搜索服务。
- 首页每次访问随机展示 3 部游戏，详情页随机推荐 3 部其他游戏，不足 3 部时展示全部候选。档案馆每页 12 部，分类和搜索覆盖全部游戏，筛选变化时回到第一页；页码与筛选条件保存在网址中，支持刷新和浏览器前进 / 后退。
- 游戏列表读取轻量的 `games.json`，只创建当前页或随机选中的卡片，并按需加载封面；不会一次性渲染全部卡片。分页大小由 `swf/index.md` 中的 `limit=12` 控制。
- 留言板与游戏评论采用 Cloudflare 审核服务；停用时显示暂未开放提示。配置见下方说明。
- 已有文章正文及外部图片地址保留，外部图片可用性仍取决于原托管站点。

## 留言板与游戏评论

当前已接入并开启 Cloudflare Worker、D1、Turnstile 与 Access。顶部“留言板”汇总游戏评论、寻找游戏、问题建议与闲聊，主帖和回复均先审核后公开。后台支持组合筛选、编辑和删除；删除主帖会一并移除其回复并保留私有审计记录。更新服务前先应用 D1 迁移，再部署 Worker；博客导航与留言页修改仍需推送 GitHub Pages。完整部署、费用与回退说明见 [tools/community/README.md](tools/community/README.md)。不要在该 YAML 或博客前端填写私钥。

GitHub Issues 留言接口、历史入口及旧版脚本已移除；停用社区服务不会切回 GitHub。仓库中的原有 Issues 不受影响。

## 更新赞助名单

赞助页面为 `/sponsors/`，入口文件是 `sponsors.html`。原 `/releases/` 地址会自动跳转到这里。游戏的在线游玩与 SWF 下载仍在各自的游戏详情页。

登录 [Cloudflare 审核后台](https://westcreeper-community.xiaoshuochyo.workers.dev/admin/)，切换到「赞助名单」即可新增、查询或编辑记录。删除会立即从公开名单移除，可在「已删除记录」恢复。公开名单直接从 Worker 读取，按日期倒序、年份分组，日常更新无需构建博客。

`_data/sponsors.json` 是迁移前的公开名单快照。D1 迁移 `0009_sponsors.sql` 将每笔原有赞助分别导入，包括匿名昵称和同名记录。上线顺序为先应用迁移，部署 Worker 并验证 `/api/sponsors`，再发布 GitHub Pages。

替换 `assets/images/sponsor-payment.png` 可以更新赞助方式。保持两个收款码完整清晰；当前原图为 2160 × 1080，若更换尺寸，请同步修改页面中图片的 `width`、`height`。原始 Excel 不会作为公开下载文件发布。

## 游戏播放器操作

- 「手机上玩？」提供横屏、触控与链接分享指南；「开启触控操作」同时展开虚拟键盘与网页内全屏。
- 虚拟键盘提供方向键、WASD、自定义与完整键盘布局。「配置按键」可逐个映射方向、A/B/X/Y、开始/选择和肩键，也可以隐藏不用的按钮。按钮下的小字表示实际发送的键盘按键。
- 「方向操作」可在十字键与八向摇杆之间切换。摇杆使用当前方向映射（方向键 / WASD / 自定义），斜向同时按下两个键；拖动可连续转向，回中、松手或触控取消时释放。摇杆选择随该游戏的按键配置保存在浏览器；完整键盘布局不显示摇杆。
- 「沉浸模式」只保留游戏画面、下方虚拟按键和右上角的「解锁沉浸模式」。工具栏、按键设置和提示文字暂时隐藏；解锁或按 Esc 后恢复之前的页面布局，不重载游戏。它不要求浏览器支持屏幕全屏，浏览器自身的地址栏仍由浏览器控制。沉浸状态不会在刷新后自动启用。
- 配置按游戏 ID 保存在访客当前浏览器的 `wc-player-keys:<id>`；不修改博客档案、不上传服务器。配置弹窗的预设在「保存并应用」后生效，取消会保留原映射。不同游戏互不影响。
- 虚拟键支持长按、重复触发和多指操作；松手、触控取消、页面失焦、收起键盘、改变布局及重新开始时释放。使用 Ruffle 0.6.0 的播放器焦点与键盘事件机制，保持 `allowScriptAccess: false`。
- 「网页内全屏」铺满网页，保留浏览器界面；Esc 或退出按钮恢复原位置。「屏幕全屏」使用浏览器 Fullscreen API，将播放器与工具栏一起全屏；不支持时切换网页内全屏。全屏时画面自适应，暂时禁用尺寸调节。
- 普通模式支持 50%–150% 的尺寸调节和重置，宽度不超过页面。音量条使用 Ruffle 的 `volume` 接口，0% 为静音；点击音量按钮静音或恢复，音量偏好保存在 `wc-player-volume`。
- 手机端仍取决于具体 SWF 与 Ruffle 的兼容性；依赖鼠标悬停、右键或复杂组合操作的游戏，建议用电脑游玩。

实现入口：`_includes/studio/player-controls.html`、`assets/js/player-controls.js` 与 `assets/js/ruffle-loader.js`。参考交互来自 [OldSWF 游戏页](https://oldswf.com/game/236) 与提供的键位配置截图；接口依据 [Ruffle PlayerV1](https://ruffle.rs/js-docs/master/interfaces/Player.PlayerV1.html) 和 [0.6.0 键盘事件处理源码](https://github.com/ruffle-rs/ruffle/blob/v0.6.0/web/src/lib.rs)。

## 本地可视化编辑器与 R2

编辑器位于仓库外的 `../westcreeper-workspace/editor/`，双击上一级目录的「打开博客编辑器.cmd」启动。浏览器访问 `http://127.0.0.1:4173`，载入博客根目录后即可管理文章、游戏和赞助名单。编辑器仅监听本机，保存前自动备份到它的 `state/backups/`，不会自动提交或推送。

- 文章：支持标题、标签、草稿、Markdown 编辑与预览、插入本地图片。已有文章保留文件名和日期，未编辑的 YAML 字段也会保留。
- 游戏：支持档案元数据、封面、操作说明、兼容提示、外部 SWF 地址或 R2 对象路径。
- 游戏档案馆和编辑器均支持分类、关键词筛选，以及中文名、英文名、作者名的正序／倒序排列。中文名与作者名按拼音、英文名按字母排序，数字按自然大小排序；空值始终放在最后。「默认顺序」保留数据文件顺序，排序操作不会重写档案数据。公开档案馆先筛选排序再分页，网址保留筛选、排序和页码。
- 每款游戏的封面统一放在 `swf/games/<id>/thumbnail.<扩展名>`，例如 `swf/games/dadnme/thumbnail.jpg`。编辑器选择本地封面后，点击「保存更改」才会将图片和档案一起写入并备份；取消编辑不会写入封面。更换扩展名时保留旧文件，避免破坏已有引用。正文插图仍保存在 `assets/uploads/`。
- 赞助：按条目新增、修改和删除，自动格式化两位小数，保留匿名昵称和留言。
- R2：支持文件夹、ZIP 或单文件扫描，核对清单后上传；保留目录结构，比较文件大小及 SHA-256 元数据，相同文件跳过，不同文件默认拒绝覆盖。上传记录在编辑器 `state/transfers/`。密钥仅存于当前进程内存，退出后需要重新填写。
- 已上传资源支持「全部 / 未建档的游戏 / 已建档的游戏 / 配套文件」筛选，以及文件名、对象路径、游戏名称搜索。按照当前载入博客的 SWF 地址或 R2 对象路径识别关联；已建档资源可直接编辑档案，保存或移除档案后自动更新筛选结果。外部程序改动档案后，点击「重新载入」同步。

R2 的公开域名保存在 `_data/storage.yml` 的 `public_base_url`，不要在仓库里保存密钥。游戏条目可使用：

```yaml
swf_key: games/flash-cn/My_Game_CN.swf
swf: /swf/games/my-game/old-local-copy.swf
```

公开域名配置完成时使用 `公开域名 + swf_key`，未配置时使用 `swf` 后备地址。也可以只给 `swf` 填完整 HTTPS 地址。播放器以 SWF 所在目录解析相对资源，因此 TXT、XML、音频等配套文件必须维持原有相对位置。内含 7z 的资源应先解压为 SWF 和配套文件才能在线游玩；7z 本身仅用于下载。

R2 控制台步骤、CORS 配置与编辑器使用方法见仓库外的 `../westcreeper-workspace/editor/README.md`。R2 账号尚未开通时，编辑器的内容管理仍可使用，上传不能执行。只有经过公开访问与浏览器游玩验证的游戏才能删掉仓库里的旧 SWF；当前已有三个游戏的本地文件继续保留。

GitHub Pages 发布站点有 1 GB 上限，构建检查会拒绝超过上限的输出。大批游戏资源请始终保留在仓库外并上传到 R2。

参考：[Pages 限制](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits)、[R2 公开访问](https://developers.cloudflare.com/r2/buckets/public-buckets/)、[R2 CORS](https://developers.cloudflare.com/r2/buckets/cors/)。

## 将本地预览产物放在仓库外

本工作区的预览运行时与临时文件位于仓库同级的 `../westcreeper-workspace/`。可运行该目录中的 `preview.ps1` 构建；它将站点输出、Jekyll 缓存、Bundler 锁文件和测试截图都放在工作目录中。

使用自己安装的 Ruby 时，也可以在仓库中运行：

```sh
bundle exec jekyll build --destination ../westcreeper-workspace/site --disable-disk-cache
```

文章、游戏、赞助数据、页面代码与回归测试仍属于仓库源码；预览产物和运行时不需要提交。根目录原有 `.gitignore` 规则继续防止默认命令产生的临时文件被加入版本控制。

### 文章评论

使用 `layout: article` 的文章自动带有独立评论区，使用现有饼干身份并先审核后公开。新文章随 GitHub Pages 发布后即可接入，文章清单有短暂缓存，通常在一两分钟内更新。留言板与审核台可按「文章评论区」筛选。

评论关联文章文件对应的 ID，而非显示标题。修改标题不会丢失评论；如果需要重命名文章文件，先从 `community-articles.json` 找到原来的 `id`，写入该文章的 front matter：`comment_id: "原来的 id"`，并保持此值不变。不要为不同文章重复使用同一个 `comment_id`。
