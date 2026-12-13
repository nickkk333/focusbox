using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using Microsoft.Win32;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace FocusBoxDesktop
{
    internal static class Program
    {
        [STAThread]
        private static int Main(string[] args)
        {
            if (args.Length >= 2 && string.Equals(args[0], "--record", StringComparison.OrdinalIgnoreCase))
            {
                return WaveRecorder.Run(args[1]);
            }

            bool openBrowser = false;
            for (int i = 0; i < args.Length; i++)
            {
                if (string.Equals(args[i], "--open", StringComparison.OrdinalIgnoreCase)) openBrowser = true;
            }

            bool createdNew;
            using (Mutex mutex = new Mutex(true, "Local\\FocusBoxTrayHost", out createdNew))
            {
                if (!createdNew)
                {
                    if (openBrowser) TrayContext.OpenBrowser();
                    return 0;
                }

                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                using (TrayContext context = new TrayContext(openBrowser))
                {
                    Application.Run(context);
                }
                GC.KeepAlive(mutex);
            }
            return 0;
        }
    }

    internal sealed class TrayContext : ApplicationContext
    {
        private const string AppUrl = "http://localhost:8130";
        private const string ApiUrl = "http://127.0.0.1:8130";

        private readonly string appDir;
        private readonly string serverExe;
        private readonly string dataDir;
        private readonly NotifyIcon notifyIcon;
        private readonly ContextMenuStrip menu;
        private readonly System.Windows.Forms.Timer timer;
        private readonly HttpClient http;

        private Process serverProcess;
        private bool exiting;
        private bool updateExit;
        private bool polling;
        private bool iconPromoted;
        private DateTime lastStartAttempt = DateTime.MinValue;
        private string versionText = string.Empty;

        public TrayContext(bool openBrowser)
        {
            appDir = Path.GetDirectoryName(Application.ExecutablePath);
            serverExe = Path.Combine(appDir, "FocusBoxDesktop.exe");
            dataDir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "FocusBox",
                "data"
            );

            http = new HttpClient();
            http.Timeout = TimeSpan.FromMilliseconds(1500);

            menu = new ContextMenuStrip();
            ToolStripMenuItem openItem = new ToolStripMenuItem("打开专注盒子");
            openItem.Font = new Font(openItem.Font, FontStyle.Bold);
            openItem.Click += delegate { OpenBrowser(); };
            menu.Items.Add(openItem);
            menu.Items.Add(new ToolStripSeparator());

            ToolStripMenuItem dataItem = new ToolStripMenuItem("打开数据文件夹");
            dataItem.Click += delegate { OpenDataFolder(); };
            menu.Items.Add(dataItem);

            ToolStripMenuItem restartItem = new ToolStripMenuItem("重启后台服务");
            restartItem.Click += delegate { RestartServer(); };
            menu.Items.Add(restartItem);
            menu.Items.Add(new ToolStripSeparator());

            ToolStripMenuItem exitItem = new ToolStripMenuItem("退出专注盒子");
            exitItem.Click += delegate { ExitApp(); };
            menu.Items.Add(exitItem);

            notifyIcon = new NotifyIcon();
            notifyIcon.Icon = LoadIcon();
            notifyIcon.Text = "专注盒子";
            notifyIcon.ContextMenuStrip = menu;
            notifyIcon.Visible = true;
            notifyIcon.DoubleClick += delegate { OpenBrowser(); };
            PromoteIcon();

            timer = new System.Windows.Forms.Timer();
            timer.Interval = 5000;
            timer.Tick += delegate { Tick(); };
            timer.Start();

            EnsureServer();
            if (openBrowser) OpenBrowser();
        }

        public static void OpenBrowser()
        {
            try
            {
                ProcessStartInfo info = new ProcessStartInfo(AppUrl);
                info.UseShellExecute = true;
                Process.Start(info);
            }
            catch
            {
                // 没有默认浏览器时忽略，服务仍在后台运行。
            }
        }

        private void OpenDataFolder()
        {
            try
            {
                Directory.CreateDirectory(dataDir);
                ProcessStartInfo info = new ProcessStartInfo("explorer.exe", "\"" + dataDir + "\"");
                info.UseShellExecute = true;
                Process.Start(info);
            }
            catch
            {
            }
        }

        private Icon LoadIcon()
        {
            try
            {
                Icon icon = Icon.ExtractAssociatedIcon(serverExe);
                if (icon != null) return icon;
            }
            catch
            {
            }
            return SystemIcons.Application;
        }

        /// <summary>
        /// Windows 11 默认把新托盘图标收进 ^ 隐藏区。第一次运行时把本程序的图标
        /// 标记为直接显示在任务栏上；如果用户以后手动改了位置，则尊重用户设置。
        /// </summary>
        private void PromoteIcon()
        {
            if (iconPromoted) return;
            try
            {
                using (RegistryKey root = Registry.CurrentUser.OpenSubKey(
                    @"Control Panel\NotifyIconSettings",
                    true
                ))
                {
                    if (root == null)
                    {
                        iconPromoted = true;
                        return;
                    }

                    string self = Path.GetFullPath(Application.ExecutablePath);
                    bool found = false;
                    string[] names = root.GetSubKeyNames();
                    for (int i = 0; i < names.Length; i++)
                    {
                        using (RegistryKey item = root.OpenSubKey(names[i], true))
                        {
                            if (item == null) continue;
                            string path = item.GetValue("ExecutablePath") as string;
                            if (string.IsNullOrEmpty(path)) continue;
                            if (!string.Equals(
                                Path.GetFullPath(path),
                                self,
                                StringComparison.OrdinalIgnoreCase
                            )) continue;

                            found = true;
                            if (item.GetValue("IsPromoted") == null)
                            {
                                item.SetValue("IsPromoted", 1, RegistryValueKind.DWord);
                            }
                        }
                    }
                    if (found) iconPromoted = true;
                }
            }
            catch
            {
                iconPromoted = true;
            }
        }

        private void UpdateText(string text)
        {
            if (string.IsNullOrEmpty(text)) text = "专注盒子";
            if (text.Length > 63) text = text.Substring(0, 63);
            if (notifyIcon.Text != text) notifyIcon.Text = text;
        }

        private void Tick()
        {
            if (exiting || polling) return;
            TickAsync();
        }

        private async void TickAsync()
        {
            polling = true;
            try
            {
                PromoteIcon();
                string status = await GetStatusAsync();
                if (status == null)
                {
                    UpdateText("专注盒子（正在启动后台服务）");
                    EnsureServer();
                    return;
                }

                Match version = Regex.Match(status, "\"version\"\\s*:\\s*\"([^\"]+)\"");
                if (version.Success) versionText = version.Groups[1].Value;

                if (Regex.IsMatch(status, "\"status\"\\s*:\\s*\"installing\""))
                {
                    // 安装程序马上要替换 exe，托盘先退出，安装完成后会由安装程序重新启动。
                    exiting = true;
                    updateExit = true;
                    timer.Stop();
                    notifyIcon.Visible = false;
                    ExitThread();
                    return;
                }

                UpdateText(string.IsNullOrEmpty(versionText) ? "专注盒子" : "专注盒子 " + versionText);
            }
            catch
            {
            }
            finally
            {
                polling = false;
            }
        }

        private async Task<string> GetStatusAsync()
        {
            try
            {
                return await http.GetStringAsync(ApiUrl + "/api/desktop/status");
            }
            catch
            {
                return null;
            }
        }

        private void EnsureServer()
        {
            if (exiting || !File.Exists(serverExe)) return;
            if (serverProcess != null && !serverProcess.HasExited) return;
            if ((DateTime.UtcNow - lastStartAttempt).TotalSeconds < 15) return;
            lastStartAttempt = DateTime.UtcNow;
            try
            {
                ProcessStartInfo info = new ProcessStartInfo(serverExe, "--silent");
                info.WorkingDirectory = appDir;
                info.UseShellExecute = false;
                info.CreateNoWindow = true;
                serverProcess = Process.Start(info);
            }
            catch
            {
            }
        }

        private async void RestartServer()
        {
            if (exiting) return;
            await ShutdownServerAsync();
            try
            {
                if (serverProcess != null && !serverProcess.HasExited) serverProcess.WaitForExit(2000);
            }
            catch
            {
            }
            KillServerProcess();
            serverProcess = null;
            lastStartAttempt = DateTime.MinValue;
            EnsureServer();
        }

        private async void ExitApp()
        {
            if (exiting) return;
            exiting = true;
            timer.Stop();
            notifyIcon.Visible = false;
            await ShutdownServerAsync();
            KillServerProcess();
            ExitThread();
        }

        private async Task ShutdownServerAsync()
        {
            try
            {
                HttpRequestMessage request = new HttpRequestMessage(HttpMethod.Post, ApiUrl + "/api/desktop/shutdown");
                request.Headers.Add("X-FocusBox-Tray", "1");
                using (HttpResponseMessage response = await http.SendAsync(request))
                {
                }
            }
            catch
            {
            }
        }

        private void KillServerProcess()
        {
            try
            {
                if (serverProcess != null && !serverProcess.HasExited) serverProcess.Kill();
            }
            catch
            {
            }

            try
            {
                Process[] processes = Process.GetProcessesByName("FocusBoxDesktop");
                for (int i = 0; i < processes.Length; i++)
                {
                    try
                    {
                        string path = processes[i].MainModule.FileName;
                        if (string.Equals(path, serverExe, StringComparison.OrdinalIgnoreCase))
                        {
                            processes[i].Kill();
                        }
                    }
                    catch
                    {
                    }
                    finally
                    {
                        processes[i].Dispose();
                    }
                }
            }
            catch
            {
            }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                timer.Dispose();
                notifyIcon.Visible = false;
                notifyIcon.Dispose();
                menu.Dispose();
                http.Dispose();
                GC.KeepAlive(updateExit);
            }
            base.Dispose(disposing);
        }
    }

    internal static class WaveRecorder
    {
        private const int SampleRate = 44100;
        private const int Channels = 1;
        private const int BitsPerSample = 16;
        private const int BufferCount = 4;
        private const int BufferSize = SampleRate * Channels * (BitsPerSample / 8) / 2;
        private const uint WaveMapper = 0xFFFFFFFF;
        private const uint CallbackEvent = 0x00050000;
        private const uint WHDR_DONE = 0x00000001;

        [StructLayout(LayoutKind.Sequential, Pack = 1)]
        private struct WAVEFORMATEX
        {
            public ushort wFormatTag;
            public ushort nChannels;
            public uint nSamplesPerSec;
            public uint nAvgBytesPerSec;
            public ushort nBlockAlign;
            public ushort wBitsPerSample;
            public ushort cbSize;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct WAVEHDR
        {
            public IntPtr lpData;
            public uint dwBufferLength;
            public uint dwBytesRecorded;
            public IntPtr dwUser;
            public uint dwFlags;
            public uint dwLoops;
            public IntPtr lpNext;
            public IntPtr reserved;
        }

        [DllImport("winmm.dll")]
        private static extern uint waveInGetNumDevs();

        [DllImport("winmm.dll")]
        private static extern uint waveInOpen(
            out IntPtr phwi,
            uint uDeviceID,
            ref WAVEFORMATEX pwfx,
            IntPtr dwCallback,
            IntPtr dwInstance,
            uint fdwOpen
        );

        [DllImport("winmm.dll")]
        private static extern uint waveInPrepareHeader(IntPtr hwi, IntPtr pwh, uint cbwh);

        [DllImport("winmm.dll")]
        private static extern uint waveInUnprepareHeader(IntPtr hwi, IntPtr pwh, uint cbwh);

        [DllImport("winmm.dll")]
        private static extern uint waveInAddBuffer(IntPtr hwi, IntPtr pwh, uint cbwh);

        [DllImport("winmm.dll")]
        private static extern uint waveInStart(IntPtr hwi);

        [DllImport("winmm.dll")]
        private static extern uint waveInStop(IntPtr hwi);

        [DllImport("winmm.dll")]
        private static extern uint waveInReset(IntPtr hwi);

        [DllImport("winmm.dll")]
        private static extern uint waveInClose(IntPtr hwi);

        public static int Run(string filePath)
        {
            try
            {
                if (waveInGetNumDevs() == 0) return Fail(2, "未检测到麦克风");

                string dir = Path.GetDirectoryName(filePath);
                if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);

                ManualResetEvent stopEvent = new ManualResetEvent(false);
                AutoResetEvent bufferEvent = new AutoResetEvent(false);
                StartStopWatcher(stopEvent);

                WAVEFORMATEX format = new WAVEFORMATEX();
                format.wFormatTag = 1;
                format.nChannels = Channels;
                format.nSamplesPerSec = SampleRate;
                format.nAvgBytesPerSec = SampleRate * Channels * (BitsPerSample / 8);
                format.nBlockAlign = (ushort)(Channels * (BitsPerSample / 8));
                format.wBitsPerSample = BitsPerSample;
                format.cbSize = 0;

                IntPtr handle;
                uint result = waveInOpen(
                    out handle,
                    WaveMapper,
                    ref format,
                    bufferEvent.SafeWaitHandle.DangerousGetHandle(),
                    IntPtr.Zero,
                    CallbackEvent
                );
                if (result != 0)
                {
                    if (result == 4) return Fail(3, "麦克风被其他程序占用");
                    return Fail(4, "无法打开麦克风（错误码 " + result + "）");
                }

                long dataBytes = 0;
                try
                {
                    using (FileStream stream = new FileStream(
                        filePath,
                        FileMode.Create,
                        FileAccess.ReadWrite,
                        FileShare.Read
                    ))
                    {
                        byte[] header = BuildHeader();
                        stream.Write(header, 0, header.Length);

                        IntPtr[] buffers = new IntPtr[BufferCount];
                        IntPtr[] headers = new IntPtr[BufferCount];
                        int headerSize = Marshal.SizeOf(typeof(WAVEHDR));

                        try
                        {
                            for (int i = 0; i < BufferCount; i++)
                            {
                                buffers[i] = Marshal.AllocHGlobal(BufferSize);
                                headers[i] = Marshal.AllocHGlobal(headerSize);
                                WAVEHDR waveHeader = new WAVEHDR();
                                waveHeader.lpData = buffers[i];
                                waveHeader.dwBufferLength = (uint)BufferSize;
                                Marshal.StructureToPtr(waveHeader, headers[i], false);
                                result = waveInPrepareHeader(handle, headers[i], (uint)headerSize);
                                if (result != 0) return Fail(4, "无法准备录音缓冲区（错误码 " + result + "）");
                                result = waveInAddBuffer(handle, headers[i], (uint)headerSize);
                                if (result != 0) return Fail(4, "无法启动录音缓冲区（错误码 " + result + "）");
                            }

                            result = waveInStart(handle);
                            if (result != 0) return Fail(4, "无法开始录音（错误码 " + result + "）");

                            Console.Out.WriteLine("READY");
                            Console.Out.Flush();

                            while (true)
                            {
                                int index = WaitHandle.WaitAny(
                                    new WaitHandle[] { stopEvent, bufferEvent },
                                    250
                                );
                                if (index == 0) break;
                                if (index == 1) dataBytes += Drain(handle, headers, stream, false);
                            }

                            waveInStop(handle);
                            Thread.Sleep(150);
                            waveInReset(handle);
                            Thread.Sleep(80);
                            dataBytes += Drain(handle, headers, stream, true);

                            for (int i = 0; i < BufferCount; i++)
                            {
                                waveInUnprepareHeader(handle, headers[i], (uint)headerSize);
                            }
                        }
                        finally
                        {
                            for (int i = 0; i < BufferCount; i++)
                            {
                                if (headers[i] != IntPtr.Zero) Marshal.FreeHGlobal(headers[i]);
                                if (buffers[i] != IntPtr.Zero) Marshal.FreeHGlobal(buffers[i]);
                            }
                        }

                        UpdateHeader(stream, dataBytes);
                        stream.Flush();
                    }
                }
                finally
                {
                    waveInClose(handle);
                    stopEvent.Close();
                    bufferEvent.Close();
                }

                Console.Out.WriteLine("DONE");
                Console.Out.Flush();
                return 0;
            }
            catch (Exception error)
            {
                return Fail(5, error.Message);
            }
        }

        private static void StartStopWatcher(ManualResetEvent stopEvent)
        {
            Thread thread = new Thread(delegate()
            {
                try
                {
                    string line;
                    while ((line = Console.In.ReadLine()) != null)
                    {
                        if (string.Equals(line.Trim(), "stop", StringComparison.OrdinalIgnoreCase)) break;
                    }
                }
                catch
                {
                }
                stopEvent.Set();
            });
            thread.IsBackground = true;
            thread.Start();
        }

        private static long Drain(IntPtr handle, IntPtr[] headers, Stream stream, bool final)
        {
            long written = 0;
            int headerSize = Marshal.SizeOf(typeof(WAVEHDR));
            for (int i = 0; i < headers.Length; i++)
            {
                WAVEHDR header = (WAVEHDR)Marshal.PtrToStructure(headers[i], typeof(WAVEHDR));
                if ((header.dwFlags & WHDR_DONE) == 0) continue;

                if (header.dwBytesRecorded > 0 && header.lpData != IntPtr.Zero)
                {
                    byte[] data = new byte[header.dwBytesRecorded];
                    Marshal.Copy(header.lpData, data, 0, data.Length);
                    stream.Write(data, 0, data.Length);
                    written += data.Length;
                }

                waveInUnprepareHeader(handle, headers[i], (uint)headerSize);
                if (!final)
                {
                    header.dwBytesRecorded = 0;
                    header.dwFlags = 0;
                    header.dwLoops = 0;
                    Marshal.StructureToPtr(header, headers[i], false);
                    waveInPrepareHeader(handle, headers[i], (uint)headerSize);
                    waveInAddBuffer(handle, headers[i], (uint)headerSize);
                }
            }
            return written;
        }

        private static byte[] BuildHeader()
        {
            byte[] header = new byte[44];
            Encoding.ASCII.GetBytes("RIFF").CopyTo(header, 0);
            WriteInt32(header, 4, 36);
            Encoding.ASCII.GetBytes("WAVE").CopyTo(header, 8);
            Encoding.ASCII.GetBytes("fmt ").CopyTo(header, 12);
            WriteInt32(header, 16, 16);
            WriteInt16(header, 20, 1);
            WriteInt16(header, 22, Channels);
            WriteInt32(header, 24, SampleRate);
            WriteInt32(header, 28, SampleRate * Channels * (BitsPerSample / 8));
            WriteInt16(header, 32, Channels * (BitsPerSample / 8));
            WriteInt16(header, 34, BitsPerSample);
            Encoding.ASCII.GetBytes("data").CopyTo(header, 36);
            WriteInt32(header, 40, 0);
            return header;
        }

        private static void UpdateHeader(Stream stream, long dataBytes)
        {
            byte[] value = new byte[4];
            WriteInt32(value, 0, (int)(36 + dataBytes));
            stream.Position = 4;
            stream.Write(value, 0, 4);

            WriteInt32(value, 0, (int)dataBytes);
            stream.Position = 40;
            stream.Write(value, 0, 4);
        }

        private static void WriteInt16(byte[] buffer, int offset, int value)
        {
            buffer[offset] = (byte)(value & 0xFF);
            buffer[offset + 1] = (byte)((value >> 8) & 0xFF);
        }

        private static void WriteInt32(byte[] buffer, int offset, int value)
        {
            buffer[offset] = (byte)(value & 0xFF);
            buffer[offset + 1] = (byte)((value >> 8) & 0xFF);
            buffer[offset + 2] = (byte)((value >> 16) & 0xFF);
            buffer[offset + 3] = (byte)((value >> 24) & 0xFF);
        }

        private static int Fail(int code, string message)
        {
            try
            {
                Console.Error.WriteLine(message);
                Console.Error.Flush();
            }
            catch
            {
            }
            return code;
        }
    }
}
