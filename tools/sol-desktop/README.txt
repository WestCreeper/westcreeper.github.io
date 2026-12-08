WestCreeper · Flash 存档编辑器（Windows 64 位）

1. 完整解压这个 ZIP。双击 WestCreeperSolEditor.exe，保留旁边的 app 文件夹和 DLL。
2. 点击「扫描常见存档目录」，查找 Flash Player、Ruffle 和旧版浏览器的 .sol 文件。
   也可以用「选择文件夹扫描」检查游戏安装目录、备份目录或自定义存档目录。
3. 在结果中点击「编辑」或「打开所在文件夹」。编辑后的 .sol 可另存到所选位置。
   扫描和打开时不会改动原文件。替换游戏存档前，请先备份并退出游戏。

适用于 Windows 10/11 x64，使用 .NET Framework 4.8 和 Microsoft Edge WebView2 Runtime。
已安装 WebView2 时可离线使用。缺少运行时可从微软下载安装：
https://developer.microsoft.com/microsoft-edge/webview2/

扫描针对磁盘上的 .sol 文件。需要编辑网页 Ruffle 保存在浏览器中的进度时，
先在游戏页面导出 .sol，再打开导出的文件。

网页入口：https://westcreeper.com/resources/sol-editor/
开源源码：https://github.com/WestCreeper/westcreeper.github.io/tree/master/tools/sol-desktop
Microsoft Edge WebView2 SDK 组件许可见 Microsoft-WebView2-LICENSE.txt。
