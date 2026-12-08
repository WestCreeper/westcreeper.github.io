using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace SolDesktop
{
    internal static class Program
    {
        [STAThread]
        private static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new EditorWindow());
        }
    }

    internal sealed class EditorWindow : Form
    {
        private const string Host = "app.sol-editor.example";
        private const string Address = "https://" + Host + "/index.html";
        private readonly WebView2 view = new WebView2 { Dock = DockStyle.Fill };
        private readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 16 * 1024 * 1024 };
        private Dictionary<string, SaveEntry> saves = new Dictionary<string, SaveEntry>();

        internal EditorWindow()
        {
            Text = "Flash 存档编辑器 · WestCreeper";
            Width = 1120;
            Height = 810;
            MinimumSize = new System.Drawing.Size(560, 540);
            StartPosition = FormStartPosition.CenterScreen;
            Controls.Add(view);
            Shown += LoadEditor;
        }

        private async void LoadEditor(object sender, EventArgs args)
        {
            try
            {
                string data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "WestCreeper", "SolEditor", "WebView2");
                var environment = await CoreWebView2Environment.CreateAsync(null, data);
                await view.EnsureCoreWebView2Async(environment);
                var core = view.CoreWebView2;
                string assets = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "app");
                if (!File.Exists(Path.Combine(assets, "index.html")))
                    throw new DirectoryNotFoundException("请将 ZIP 完整解压，保留 exe 旁的 app 文件夹。");
                core.SetVirtualHostNameToFolderMapping(Host, assets, CoreWebView2HostResourceAccessKind.Deny);
                core.Settings.AreHostObjectsAllowed = false;
                core.Settings.AreDevToolsEnabled = false;
                core.Settings.IsPasswordAutosaveEnabled = false;
                core.Settings.IsGeneralAutofillEnabled = false;
                core.NavigationStarting += (s, e) => e.Cancel = e.Uri != Address;
                core.FrameNavigationStarting += (s, e) => e.Cancel = true;
                core.NewWindowRequested += (s, e) => e.Handled = true;
                core.WebMessageReceived += Receive;
                core.DownloadStarting += SaveAs;
                core.AddWebResourceRequestedFilter("https://" + Host + "/saves/*", CoreWebView2WebResourceContext.All,
                    CoreWebView2WebResourceRequestSourceKinds.All);
                core.WebResourceRequested += ReadSave;
                core.Navigate(Address);
            }
            catch (WebView2RuntimeNotFoundException)
            {
                StartupFailure("缺少 Microsoft Edge WebView2 Runtime。安装运行时后再打开本工具。下载地址：https://developer.microsoft.com/microsoft-edge/webview2/");
            }
            catch (Exception e) { StartupFailure(e.Message); }
        }

        private void StartupFailure(string message)
        {
            MessageBox.Show(this, message, Text, MessageBoxButtons.OK, MessageBoxIcon.Error);
            Close();
        }

        private async void Receive(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            if (e.Source != Address) return;
            string raw = e.WebMessageAsJson;
            if (raw.Length > 4096) return;
            int request;
            Dictionary<string, object> message;
            try
            {
                message = json.Deserialize<Dictionary<string, object>>(raw);
                object value;
                if (message == null || !message.TryGetValue("request", out value) || !(value is int)) return;
                request = (int)value;
            }
            catch (ArgumentException) { return; }
            catch (InvalidOperationException) { return; }

            try
            {
                object action;
                if (!message.TryGetValue("action", out action)) return;
                object output;
                switch (action as string)
                {
                    case "scan-defaults":
                        output = await Scan(SaveCatalog.DefaultRoots());
                        break;
                    case "scan-folder":
                        await Task.Yield();
                        using (var dialog = new FolderBrowserDialog
                        {
                            Description = "选择包含 .sol 存档的文件夹",
                            ShowNewFolderButton = false,
                        })
                        {
                            output = dialog.ShowDialog(this) == DialogResult.OK
                                ? await Scan(new[] { dialog.SelectedPath }) : null;
                        }
                        break;
                    case "reveal":
                        object id;
                        SaveEntry file;
                        if (!message.TryGetValue("id", out id) || !(id is string)
                            || !saves.TryGetValue((string)id, out file) || !SaveCatalog.IsAvailable(file))
                            throw new IOException("文件已移动或无法访问。请重新扫描。");
                        Process.Start(new ProcessStartInfo { FileName = file.directory, Verb = "open", UseShellExecute = true });
                        output = true;
                        break;
                    default:
                        return;
                }
                Reply(new { request = request, value = output });
            }
            catch (Exception error) { Reply(new { request = request, error = error.Message }); }
        }

        private async Task<ScanResult> Scan(IEnumerable<string> roots)
        {
            var result = await Task.Run(() => SaveCatalog.Scan(roots));
            saves = result.files.ToDictionary(file => file.id);
            return result;
        }

        private void Reply(object message)
        {
            if (!IsDisposed && !Disposing) view.CoreWebView2.PostWebMessageAsJson(json.Serialize(message));
        }

        private async void ReadSave(object sender, CoreWebView2WebResourceRequestedEventArgs e)
        {
            var url = new Uri(e.Request.Uri);
            var environment = view.CoreWebView2.Environment;
            SaveEntry file;
            if (e.Request.Method != "GET" || !saves.TryGetValue(url.AbsolutePath.Substring("/saves/".Length), out file))
            {
                e.Response = environment.CreateWebResourceResponse(null, 404, "Not Found", "Cache-Control: no-store");
                return;
            }
            var deferral = e.GetDeferral();
            try
            {
                MemoryStream data = null;
                try { data = await Task.Run(() => SaveCatalog.Read(file)); }
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
                e.Response = data == null
                    ? environment.CreateWebResourceResponse(null, 404, "Not Found", "Cache-Control: no-store")
                    : environment.CreateWebResourceResponse(data, 200, "OK", "Content-Type: application/octet-stream\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff");
            }
            finally { deferral.Complete(); }
        }

        private async void SaveAs(object sender, CoreWebView2DownloadStartingEventArgs e)
        {
            e.Handled = true;
            var deferral = e.GetDeferral();
            try
            {
                await Task.Yield();
                if (!e.DownloadOperation.Uri.StartsWith("blob:https://" + Host + "/", StringComparison.Ordinal))
                {
                    e.Cancel = true;
                    return;
                }
                using (var dialog = new SaveFileDialog
                {
                    Title = "导出修改后的 .sol 存档",
                    Filter = "Flash 存档 (*.sol)|*.sol",
                    FileName = Path.GetFileName(e.ResultFilePath),
                    DefaultExt = "sol",
                    AddExtension = true,
                    OverwritePrompt = true,
                })
                {
                    if (dialog.ShowDialog(this) == DialogResult.OK) e.ResultFilePath = dialog.FileName;
                    else e.Cancel = true;
                }
            }
            finally { deferral.Complete(); }
        }
    }
}
