using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Windows.Forms;

namespace PieDropsLauncher {
  static class Program {
    static string QuoteArg(string arg) {
      if (string.IsNullOrEmpty(arg)) return "\"\"";
      if (arg.IndexOfAny(new[] { ' ', '\t', '"' }) == -1) return arg;
      return "\"" + arg.Replace("\"", "\\\"") + "\"";
    }

    [STAThread]
    static void Main(string[] args) {
      string rootDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
      string entryScript = Path.Combine(rootDir, "src", "index.js");
      if (!File.Exists(entryScript)) {
        MessageBox.Show(
          "Could not find src\\index.js next to PieDrops.exe.\nPlease reinstall PieDrops using PieDrops-Setup.exe.",
          "PieDrops",
          MessageBoxButtons.OK,
          MessageBoxIcon.Error
        );
        return;
      }

      string bundledNode = Path.Combine(rootDir, "runtime", "node.exe");
      string nodeExe = File.Exists(bundledNode) ? bundledNode : "node.exe";

      var argParts = new List<string> { QuoteArg(entryScript) };
      if (args != null) {
        foreach (string a in args) {
          argParts.Add(QuoteArg(a));
        }
      }

      try {
        var psi = new ProcessStartInfo {
          FileName = nodeExe,
          Arguments = string.Join(" ", argParts),
          WorkingDirectory = rootDir,
          UseShellExecute = false,
          CreateNoWindow = true,
          WindowStyle = ProcessWindowStyle.Hidden
        };
        Process.Start(psi);
      } catch (Exception ex) {
        MessageBox.Show(
          "Failed to start PieDrops (" + ex.Message + ").\nMake sure runtime\\node.exe or Node.js 22+ is available.",
          "PieDrops",
          MessageBoxButtons.OK,
          MessageBoxIcon.Error
        );
      }
    }
  }
}
