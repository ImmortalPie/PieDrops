using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Reflection;
using System.Threading;
using System.Windows.Forms;

namespace PieDropsInstaller {
  static class Program {
    [STAThread]
    static int Main(string[] args) {
      bool silent = false;
      bool noShortcuts = false;
      bool noRelaunch = false;
      string targetDir = null;
      int waitPid = 0;
      int port = 47821;

      if (args != null) {
        for (int i = 0; i < args.Length; i++) {
          string a = args[i] ?? "";
          if (string.Equals(a, "--silent", StringComparison.OrdinalIgnoreCase)) {
            silent = true;
          } else if (string.Equals(a, "--no-shortcuts", StringComparison.OrdinalIgnoreCase)) {
            noShortcuts = true;
          } else if (string.Equals(a, "--no-relaunch", StringComparison.OrdinalIgnoreCase)) {
            noRelaunch = true;
          } else if (string.Equals(a, "--dir", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length) {
            targetDir = (args[++i] ?? "").Trim().Trim('"');
          } else if (string.Equals(a, "--wait-pid", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length) {
            int parsedPid;
            if (int.TryParse(args[++i], out parsedPid) && parsedPid > 0) waitPid = parsedPid;
          } else if (string.Equals(a, "--port", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length) {
            int parsedPort;
            if (int.TryParse(args[++i], out parsedPort) && parsedPort > 0 && parsedPort <= 65535) port = parsedPort;
          }
        }
      }

      if (silent) {
        if (string.IsNullOrEmpty(targetDir)) {
          targetDir = InstallerEngine.GetDefaultInstallDir();
        }
        try {
          InstallerEngine.StopRunningPieDrops(port, waitPid);
          InstallerEngine.InstallFromEmbeddedZip(targetDir);

          string exePath = Path.Combine(targetDir, "PieDrops.exe");
          string icoPath = Path.Combine(targetDir, "assets", "piedrops.ico");

          if (!noShortcuts) {
            string startMenuDir = Path.Combine(
              Environment.GetFolderPath(Environment.SpecialFolder.Programs)
            );
            InstallerEngine.CreateShortcut(Path.Combine(startMenuDir, "PieDrops.lnk"), exePath, targetDir, icoPath);
          }

          if (!noRelaunch && File.Exists(exePath)) {
            Process.Start(new ProcessStartInfo {
              FileName = exePath,
              WorkingDirectory = targetDir,
              UseShellExecute = true
            });
          }
          return 0;
        } catch (Exception ex) {
          MessageBox.Show(
            "PieDrops automatic update failed:\n" + ex.Message + "\n\nYou can re-run PieDrops-Setup.exe manually to complete the update.",
            "PieDrops Update",
            MessageBoxButtons.OK,
            MessageBoxIcon.Error
          );
          return 1;
        }
      }

      Application.EnableVisualStyles();
      Application.SetCompatibleTextRenderingDefault(false);
      Application.Run(new InstallerForm(targetDir, port));
      return 0;
    }
  }

  class InstallerForm : Form {
    private TextBox pathBox;
    private CheckBox desktopShortcutBox;
    private CheckBox launchAfterBox;
    private Button installBtn;
    private Button browseBtn;
    private Label statusLabel;
    private int shutdownPort;

    public InstallerForm(string initialDir = null, int port = 47821) {
      shutdownPort = port;
      Text = "PieDrops Setup";
      FormBorderStyle = FormBorderStyle.FixedDialog;
      MaximizeBox = false;
      StartPosition = FormStartPosition.CenterScreen;
      ClientSize = new Size(460, 250);
      BackColor = Color.FromArgb(14, 16, 21);
      ForeColor = Color.FromArgb(238, 241, 247);
      Font = new Font("Segoe UI", 9.5f);

      try {
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
      } catch {}

      var title = new Label {
        Text = "Install PieDrops",
        Font = new Font("Segoe UI", 14f, FontStyle.Bold),
        Location = new Point(20, 16),
        AutoSize = true
      };
      Controls.Add(title);

      var subtitle = new Label {
        Text = "Lightweight Twitch & Kick Drops watcher and auto-claimer.",
        ForeColor = Color.FromArgb(148, 160, 184),
        Location = new Point(20, 44),
        AutoSize = true
      };
      Controls.Add(subtitle);

      var pathLabel = new Label {
        Text = "Install location:",
        Location = new Point(20, 78),
        AutoSize = true
      };
      Controls.Add(pathLabel);

      string defaultDir = !string.IsNullOrEmpty(initialDir)
        ? initialDir
        : InstallerEngine.GetDefaultInstallDir();

      pathBox = new TextBox {
        Text = defaultDir,
        Location = new Point(20, 100),
        Size = new Size(330, 25),
        BackColor = Color.FromArgb(29, 34, 48),
        ForeColor = Color.FromArgb(238, 241, 247),
        BorderStyle = BorderStyle.FixedSingle
      };
      Controls.Add(pathBox);

      browseBtn = new Button {
        Text = "Browse...",
        Location = new Point(358, 99),
        Size = new Size(82, 26),
        FlatStyle = FlatStyle.Flat,
        BackColor = Color.FromArgb(29, 34, 48),
        ForeColor = Color.FromArgb(238, 241, 247)
      };
      browseBtn.FlatAppearance.BorderColor = Color.FromArgb(40, 46, 64);
      browseBtn.Click += (s, e) => {
        using (var dlg = new FolderBrowserDialog { SelectedPath = pathBox.Text }) {
          if (dlg.ShowDialog() == DialogResult.OK) {
            pathBox.Text = dlg.SelectedPath;
          }
        }
      };
      Controls.Add(browseBtn);

      desktopShortcutBox = new CheckBox {
        Text = "Create Desktop shortcut",
        Checked = true,
        Location = new Point(20, 138),
        AutoSize = true
      };
      Controls.Add(desktopShortcutBox);

      launchAfterBox = new CheckBox {
        Text = "Launch PieDrops after installation",
        Checked = true,
        Location = new Point(20, 164),
        AutoSize = true
      };
      Controls.Add(launchAfterBox);

      statusLabel = new Label {
        Text = "",
        ForeColor = Color.FromArgb(148, 160, 184),
        Location = new Point(20, 204),
        Size = new Size(300, 24)
      };
      Controls.Add(statusLabel);

      installBtn = new Button {
        Text = "Install",
        Location = new Point(332, 198),
        Size = new Size(108, 32),
        FlatStyle = FlatStyle.Flat,
        BackColor = Color.FromArgb(145, 70, 255),
        ForeColor = Color.White,
        Font = new Font("Segoe UI", 9.5f, FontStyle.Bold)
      };
      installBtn.FlatAppearance.BorderSize = 0;
      installBtn.Click += OnInstallClick;
      Controls.Add(installBtn);
    }

    private void OnInstallClick(object sender, EventArgs e) {
      string targetDir = (pathBox.Text ?? "").Trim();
      if (string.IsNullOrEmpty(targetDir)) {
        MessageBox.Show("Please choose an install folder.", "PieDrops Setup", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        return;
      }

      installBtn.Enabled = false;
      browseBtn.Enabled = false;
      statusLabel.Text = "Stopping any running instance...";
      Application.DoEvents();

      try {
        InstallerEngine.StopRunningPieDrops(shutdownPort, 0);
        statusLabel.Text = "Extracting PieDrops files...";
        Application.DoEvents();

        InstallerEngine.InstallFromEmbeddedZip(targetDir);

        string exePath = Path.Combine(targetDir, "PieDrops.exe");
        string icoPath = Path.Combine(targetDir, "assets", "piedrops.ico");

        string startMenuDir = Path.Combine(
          Environment.GetFolderPath(Environment.SpecialFolder.Programs)
        );
        InstallerEngine.CreateShortcut(Path.Combine(startMenuDir, "PieDrops.lnk"), exePath, targetDir, icoPath);

        if (desktopShortcutBox.Checked) {
          string desktopDir = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
          InstallerEngine.CreateShortcut(Path.Combine(desktopDir, "PieDrops.lnk"), exePath, targetDir, icoPath);
        }

        statusLabel.Text = "Installed!";
        if (launchAfterBox.Checked && File.Exists(exePath)) {
          Process.Start(new ProcessStartInfo {
            FileName = exePath,
            WorkingDirectory = targetDir,
            UseShellExecute = true
          });
        } else {
          MessageBox.Show("PieDrops has been installed to:\n" + targetDir, "PieDrops Setup", MessageBoxButtons.OK, MessageBoxIcon.Information);
        }
        Close();
      } catch (Exception ex) {
        statusLabel.Text = "Installation failed.";
        installBtn.Enabled = true;
        browseBtn.Enabled = true;
        MessageBox.Show("Installation failed:\n" + ex.Message, "PieDrops Setup", MessageBoxButtons.OK, MessageBoxIcon.Error);
      }
    }
  }

  static class InstallerEngine {
    public static string GetDefaultInstallDir() {
      return Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "Programs",
        "PieDrops"
      );
    }

    public static void StopRunningPieDrops(int port, int waitPid) {
      try {
        var req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + port + "/api/app/shutdown");
        req.Method = "POST";
        req.ContentType = "application/json";
        req.Timeout = 1500;
        using (var stream = req.GetRequestStream()) {
          byte[] body = System.Text.Encoding.UTF8.GetBytes("{}");
          stream.Write(body, 0, body.Length);
        }
        using (req.GetResponse()) {}
      } catch {
        // Already shutting down or not running
      }

      if (waitPid > 0) {
        try {
          using (var proc = Process.GetProcessById(waitPid)) {
            if (!proc.HasExited) {
              proc.WaitForExit(15000);
            }
          }
        } catch {
          // Process already exited
        }
      } else {
        Thread.Sleep(1500);
      }

      // Give exiting child handles (tray/Edge) a brief moment to release locks
      Thread.Sleep(500);
    }

    public static void InstallFromEmbeddedZip(string targetDir) {
      string tempDir = Path.Combine(Path.GetTempPath(), "piedrops-setup-" + Guid.NewGuid().ToString("N").Substring(0, 8));
      Directory.CreateDirectory(tempDir);

      try {
        string zipPath = Path.Combine(tempDir, "payload.zip");
        using (Stream res = Assembly.GetExecutingAssembly().GetManifestResourceStream("PieDrops-Portable.zip")) {
          if (res == null) {
            throw new InvalidOperationException("Embedded PieDrops-Portable.zip resource is missing.");
          }
          using (var fs = File.Create(zipPath)) {
            res.CopyTo(fs);
          }
        }

        string extractDir = Path.Combine(tempDir, "extracted");
        ZipFile.ExtractToDirectory(zipPath, extractDir);

        string sourceRoot = Path.Combine(extractDir, "PieDrops");
        if (!Directory.Exists(sourceRoot)) {
          sourceRoot = extractDir;
        }

        Directory.CreateDirectory(targetDir);
        CopyDirectory(sourceRoot, targetDir);
      } finally {
        try { Directory.Delete(tempDir, true); } catch {}
      }
    }

    private static void CopyFileWithRetry(string sourceFile, string destFile) {
      const int maxAttempts = 15;
      for (int attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
          File.Copy(sourceFile, destFile, true);
          return;
        } catch (IOException) {
          if (attempt == maxAttempts) throw;
          Thread.Sleep(400);
        } catch (UnauthorizedAccessException) {
          if (attempt == maxAttempts) throw;
          Thread.Sleep(400);
        }
      }
    }

    private static void CopyDirectory(string sourceDir, string targetDir) {
      Directory.CreateDirectory(targetDir);
      foreach (string file in Directory.GetFiles(sourceDir)) {
        string dest = Path.Combine(targetDir, Path.GetFileName(file));
        CopyFileWithRetry(file, dest);
      }
      foreach (string dir in Directory.GetDirectories(sourceDir)) {
        string name = Path.GetFileName(dir);
        if (string.Equals(name, "data", StringComparison.OrdinalIgnoreCase)) {
          continue;
        }
        CopyDirectory(dir, Path.Combine(targetDir, name));
      }
    }

    public static void CreateShortcut(string shortcutPath, string targetPath, string workingDir, string iconPath) {
      Type shellType = Type.GetTypeFromProgID("WScript.Shell");
      if (shellType == null) return;
      dynamic shell = Activator.CreateInstance(shellType);
      dynamic shortcut = shell.CreateShortcut(shortcutPath);
      shortcut.TargetPath = targetPath;
      shortcut.WorkingDirectory = workingDir;
      if (File.Exists(iconPath)) {
        shortcut.IconLocation = iconPath + ",0";
      }
      shortcut.Save();
    }
  }
}
