WestCreeper · Flash 存档编辑器 2.0（Windows 64 位）

1. 解压并双击 WestCreeperSolEditor.exe。适用于 Windows 10/11 x64，可独立离线运行。
2. 点击「扫描常见存档目录」，查找 Flash Player、Ruffle 和旧版浏览器的 .sol 文件。
   也可以用「选择文件夹扫描」检查游戏安装目录、备份目录或自定义存档目录。
3. 双击结果可直接编辑，选中时可以复制完整目录或点「打开所在文件夹」。
4. 以列表或目录模式浏览变量。按列排序，搜索变量，或用字段路径新增变量。
   已有变量可以查看详情、编辑类型和值、删除或撤销。修改后的 .sol 可另存到所选位置。
   扫描和打开时不会改动原文件。替换游戏存档前，请先备份并退出游戏。

此版本使用 Rust 和 Windows 原生控件。代码与依赖许可见随包附带的文件。

扫描针对磁盘上的 .sol 文件。需要编辑网页 Ruffle 保存在浏览器中的进度时，
先在游戏页面导出 .sol，再打开导出的文件。

网页入口：https://westcreeper.com/resources/sol-editor/
开源源码：https://github.com/WestCreeper/westcreeper.github.io/tree/master/tools/sol-desktop
