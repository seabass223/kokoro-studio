using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Windows.Forms;

[assembly: AssemblyTitle("Kokoro Studio")]
[assembly: AssemblyProduct("Kokoro Studio")]
[assembly: AssemblyVersion("1.1.0.0")]

internal static class Launcher
{
    [STAThread]
    private static int Main(string[] args)
    {
        bool check = args.Length == 1 && args[0] == "--check";
        try
        {
            string root = AppDomain.CurrentDomain.BaseDirectory;
            string python = Path.Combine(root, @".venv\Scripts\python.exe");
            if (!File.Exists(python))
            {
                if (!File.Exists(Path.Combine(root, "runtime.local.json")))
                    throw new FileNotFoundException("Run Install.cmd to create the studio environment.");
                python = "python.exe";
            }
            var options = new ProcessStartInfo
            {
                WorkingDirectory = root,
                FileName = python,
                Arguments = "-X utf8 studio.py " + (check ? "check" : "launch"),
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardError = true,
                StandardErrorEncoding = System.Text.Encoding.UTF8
            };
            using (var child = Process.Start(options))
            {
                string error = child.StandardError.ReadToEnd();
                child.WaitForExit();
                if (child.ExitCode != 0)
                    throw new Exception(error.Trim().Length != 0 ? error.Trim() : "Studio could not start. Check logs\\studio.log.");
            }
            return 0;
        }
        catch (Exception exc)
        {
            if (check)
                Console.Error.WriteLine(exc.Message);
            else
                MessageBox.Show(exc.Message, "Kokoro Studio", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}
