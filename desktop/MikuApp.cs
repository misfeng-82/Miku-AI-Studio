/* Miku AI 创作平台 —— 原生桌面壳（WinForms + WebView2）

   学墨笔（MoBiApp.cs）的启动方式：双击 exe 直接出窗口，不弹 cmd 黑框。
   差别是墨笔纯静态页面，我们是 Node 后端，所以壳还要负责：
     1) 用 CreateNoWindow 静默拉起 node.exe（子进程不带控制台）；
     2) 轮询 /api/meta，等引擎就绪再导航，避免白屏；
     3) 退出时 taskkill /PID <pid> /T /F，连 canvas 子进程一起收掉，
        不留在后台占端口（墨笔没有这个问题，因为它是单进程）。
*/

using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

static class MikuBootstrap
{
    public const string AppTitle = "Miku AI 创作平台";

    [DllImport("user32.dll")]
    static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")]
    static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")]
    static extern bool SetForegroundWindow(IntPtr hWnd);

    [STAThread]
    static void Main(string[] args)
    {
        try { SetProcessDPIAware(); } catch { }

        bool created;
        Mutex single = new Mutex(true, "MikuAIStudio.SingleInstance", out created);
        if (!created) { ActivateExisting(); return; }

        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);

        try { Application.Run(new MikuForm()); }
        catch (Exception ex)
        {
            try
            {
                string dir = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "data");
                Directory.CreateDirectory(dir);
                File.WriteAllText(Path.Combine(dir, "shell-error.txt"), ex.ToString());
            }
            catch { }
            MessageBox.Show(ex.ToString(), "Miku 启动失败", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }

    static void ActivateExisting()
    {
        Process current = Process.GetCurrentProcess();
        foreach (Process p in Process.GetProcessesByName(current.ProcessName))
        {
            if (p.Id == current.Id) continue;
            try
            {
                if (p.MainWindowHandle != IntPtr.Zero)
                {
                    ShowWindow(p.MainWindowHandle, 9);
                    SetForegroundWindow(p.MainWindowHandle);
                    return;
                }
            }
            catch { }
        }
    }
}

class MikuForm : Form
{
    const int PORT = 8788;
    const int CANVAS_PORT = 5181;
    const string BASE_URL = "http://127.0.0.1:8788";

    readonly string baseDir = AppDomain.CurrentDomain.BaseDirectory;
    Process server;
    WebView2 web;
    Label splash;
    bool webInited = false;

    public MikuForm()
    {
        Text = MikuBootstrap.AppTitle;
        StartPosition = FormStartPosition.CenterScreen;
        ClientSize = new Size(1360, 860);
        MinimumSize = new Size(1024, 640);
        BackColor = Color.FromArgb(246, 246, 248);
        try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }

        BuildMenu();

        splash = new Label();
        splash.Dock = DockStyle.Fill;
        splash.TextAlign = ContentAlignment.MiddleCenter;
        splash.Font = new Font("Microsoft YaHei UI", 12f);
        splash.ForeColor = Color.FromArgb(88, 90, 100);
        splash.Text = "正在启动本地引擎…";
        Controls.Add(splash);

        web = new WebView2();
        web.Dock = DockStyle.Fill;
        web.Visible = false;
        web.DefaultBackgroundColor = Color.FromArgb(246, 246, 248);
        Controls.Add(web);

        Load += delegate { Bootstrap(); };
        FormClosing += delegate { StopServer(); };
    }

    /* ---------------- 菜单（和墨笔同构：文件 / 视图 / 帮助） ---------------- */

    void BuildMenu()
    {
        MenuStrip menu = new MenuStrip();
        menu.RenderMode = ToolStripRenderMode.System;

        ToolStripMenuItem file = new ToolStripMenuItem("文件(&F)");
        file.DropDownItems.Add(new ToolStripMenuItem("打开数据目录", null, delegate { OpenFolder(); }));
        file.DropDownItems.Add(new ToolStripMenuItem("打开日志", null, delegate { OpenLog(); }));
        file.DropDownItems.Add(new ToolStripSeparator());
        ToolStripMenuItem exit = new ToolStripMenuItem("退出", null, delegate { Close(); });
        exit.ShortcutKeys = Keys.Alt | Keys.F4;
        file.DropDownItems.Add(exit);

        ToolStripMenuItem view = new ToolStripMenuItem("视图(&V)");
        ToolStripMenuItem refresh = new ToolStripMenuItem("刷新", null, delegate { Reload(); });
        refresh.ShortcutKeys = Keys.F5;
        view.DropDownItems.Add(refresh);
        view.DropDownItems.Add(new ToolStripSeparator());
        view.DropDownItems.Add(new ToolStripMenuItem("放大", null, delegate { Zoom(1.1); }));
        view.DropDownItems.Add(new ToolStripMenuItem("缩小", null, delegate { Zoom(1 / 1.1); }));
        view.DropDownItems.Add(new ToolStripMenuItem("重置缩放", null, delegate { Zoom(0); }));

        ToolStripMenuItem help = new ToolStripMenuItem("帮助(&H)");
        help.DropDownItems.Add(new ToolStripMenuItem("重启本地引擎", null, delegate { RestartServer(); }));
        help.DropDownItems.Add(new ToolStripMenuItem("在系统浏览器打开", null, delegate { OpenInBrowser(); }));
        help.DropDownItems.Add(new ToolStripSeparator());
        help.DropDownItems.Add(new ToolStripMenuItem("关于", null, delegate { About(); }));

        menu.Items.Add(file);
        menu.Items.Add(view);
        menu.Items.Add(help);
        MainMenuStrip = menu;
        Controls.Add(menu);
    }

    /* ---------------- 启动流程 ---------------- */

    async void Bootstrap()
    {
        SetSplash("正在启动本地引擎…");
        StartServer();
        bool ok = await WaitReady(25000);
        if (!ok)
        {
            string log = Path.Combine(baseDir, "data", "server.log");
            SetSplash("本地引擎没有在 25 秒内起来。\r\n\r\n" +
                "日志：" + log + "\r\n\r\n" +
                "可以点「帮助 → 重启本地引擎」重试，或看日志里最后几行报错。");
            return;
        }
        await InitBrowser();
    }

    void StartServer()
    {
        if (server != null)
        {
            try { if (!server.HasExited) return; } catch { }
        }

        string node = Path.Combine(baseDir, "node.exe");
        if (!File.Exists(node)) node = "node.exe";

        string dataDir = Path.Combine(baseDir, "data");
        try { Directory.CreateDirectory(dataDir); } catch { }
        string logPath = Path.Combine(dataDir, "server.log");

        ProcessStartInfo psi = new ProcessStartInfo();
        psi.FileName = node;
        psi.Arguments = "src" + Path.DirectorySeparatorChar + "server.js";
        psi.WorkingDirectory = baseDir;
        psi.UseShellExecute = false;
        psi.CreateNoWindow = true;          // ★ 这一行是「不弹 cmd」的关键
        psi.WindowStyle = ProcessWindowStyle.Hidden;
        psi.RedirectStandardOutput = true;
        psi.RedirectStandardError = true;
        psi.EnvironmentVariables["PORT"] = PORT.ToString();
        psi.EnvironmentVariables["HOST"] = "127.0.0.1";
        psi.EnvironmentVariables["CANVAS_PORT"] = CANVAS_PORT.ToString();
        psi.EnvironmentVariables["DATA_DIR"] = dataDir;
        psi.EnvironmentVariables["WIPE_KEY_ON_START"] = "0";

        try { File.WriteAllText(logPath, "---- " + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " 启动 ----\r\n", Encoding.UTF8); } catch { }

        server = Process.Start(psi);
        server.OutputDataReceived += delegate(object s, DataReceivedEventArgs e) { AppendLog(logPath, e.Data); };
        server.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e) { AppendLog(logPath, e.Data); };
        server.BeginOutputReadLine();
        server.BeginErrorReadLine();
    }

    static void AppendLog(string path, string line)
    {
        if (line == null) return;
        try { File.AppendAllText(path, line + "\r\n", Encoding.UTF8); } catch { }
    }

    async Task<bool> WaitReady(int timeoutMs)
    {
        int waited = 0;
        HttpClient http = new HttpClient();
        http.Timeout = TimeSpan.FromMilliseconds(1500);
        try
        {
            while (waited < timeoutMs)
            {
                try
                {
                    HttpResponseMessage resp = await http.GetAsync(BASE_URL + "/api/meta");
                    if (resp.IsSuccessStatusCode) return true;
                }
                catch { }
                await Task.Delay(600);
                waited += 600;
            }
        }
        finally { http.Dispose(); }
        return false;
    }

    async Task InitBrowser()
    {
        if (!webInited)
        {
            SetSplash("正在打开界面…");
            try
            {
                CoreWebView2EnvironmentOptions opts =
                    new CoreWebView2EnvironmentOptions("--autoplay-policy=no-user-gesture-required");
                string profile = Path.Combine(baseDir, "data", "webview2");
                Directory.CreateDirectory(profile);
                CoreWebView2Environment env = await CoreWebView2Environment.CreateAsync(null, profile, opts);
                await web.EnsureCoreWebView2Async(env);

                CoreWebView2 core = web.CoreWebView2;
                core.Settings.AreDefaultContextMenusEnabled = false;
                core.Settings.IsStatusBarEnabled = false;
                core.Settings.AreDevToolsEnabled = true;
                core.Settings.IsZoomControlEnabled = true;

                core.NewWindowRequested += delegate(object s, CoreWebView2NewWindowRequestedEventArgs e)
                {
                    e.Handled = true;
                    try { Process.Start(e.Uri); } catch { }
                };
                core.DocumentTitleChanged += delegate
                {
                    try
                    {
                        string t = core.DocumentTitle;
                        Text = string.IsNullOrEmpty(t) ? MikuBootstrap.AppTitle : t;
                    }
                    catch { }
                };
                core.ProcessFailed += delegate(object s, CoreWebView2ProcessFailedEventArgs e)
                {
                    AppendLog(Path.Combine(baseDir, "data", "server.log"),
                        "[webview] process failed: " + e.ProcessFailedKind);
                };
                webInited = true;
            }
            catch (Exception ex)
            {
                SetSplash("内置浏览器（WebView2）初始化失败：\r\n" + ex.Message +
                    "\r\n\r\n已改用系统浏览器打开；也可安装 WebView2 运行时后重开本程序。");
                try { Process.Start(BASE_URL); } catch { }
                return;
            }
        }

        splash.Visible = false;
        web.Visible = true;
        web.BringToFront();
        try { web.CoreWebView2.Navigate(BASE_URL + "/"); } catch { }
    }

    /* ---------------- 服务生命周期 ---------------- */

    void StopServer()
    {
        try
        {
            if (server == null) return;
            if (server.HasExited) { server = null; return; }
            string taskkill = Path.Combine(Environment.SystemDirectory, "taskkill.exe");
            if (File.Exists(taskkill))
            {
                ProcessStartInfo kill = new ProcessStartInfo();
                kill.FileName = taskkill;
                kill.Arguments = "/PID " + server.Id + " /T /F";
                kill.CreateNoWindow = true;
                kill.UseShellExecute = false;
                kill.WindowStyle = ProcessWindowStyle.Hidden;
                Process.Start(kill);
            }
            else { server.Kill(); }   // 兜底：只杀主进程，canvas 可能留下
            server.WaitForExit(3000);
        }
        catch { }
        finally { server = null; }
    }

    async void RestartServer()
    {
        splash.Visible = true;
        web.Visible = false;
        SetSplash("正在重启本地引擎…");
        StopServer();
        await Task.Delay(900);
        StartServer();
        if (await WaitReady(30000)) { await InitBrowser(); }
        else SetSplash("重启失败。看 data\\server.log 的最后几行。");
    }

    /* ---------------- 小工具 ---------------- */

    void SetSplash(string text)
    {
        splash.Text = text;
        splash.Visible = true;
        splash.BringToFront();
    }

    void Reload()
    {
        try { if (web.CoreWebView2 != null) web.CoreWebView2.Reload(); } catch { }
    }

    void Zoom(double factor)
    {
        try
        {
            if (web.CoreWebView2 == null) return;
            if (factor == 0) web.ZoomFactor = 1.0;
            else web.ZoomFactor = Math.Max(0.5, Math.Min(3.0, web.ZoomFactor * factor));
        }
        catch { }
    }

    void OpenFolder()
    {
        try { Process.Start(Path.Combine(Environment.SystemDirectory, "explorer.exe"), "\"" + Path.Combine(baseDir, "data") + "\""); } catch { }
    }

    void OpenLog()
    {
        try { Process.Start(Path.Combine(Environment.SystemDirectory, "notepad.exe"), "\"" + Path.Combine(baseDir, "data", "server.log") + "\""); } catch { }
    }

    void OpenInBrowser()
    {
        try { Process.Start(BASE_URL); } catch { }
    }

    void About()
    {
        MessageBox.Show(
            "Miku AI 创作平台\r\n\r\n" +
            "本地引擎 + 无限画布，双击即开，不弹命令行窗口。\r\n" +
            "引擎地址：http://127.0.0.1:8788\r\n" +
            "画布端口：" + CANVAS_PORT + "\r\n\r\n" +
            "关闭本窗口会连同引擎一起退出。",
            "关于", MessageBoxButtons.OK, MessageBoxIcon.Information);
    }
}
