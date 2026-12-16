// .NET Framework 4.8, in-box C# compiler. One request at a time over inherited pipes.
using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

internal sealed class Connection {
    public string headline { get; set; }
    public string note { get; set; }
    public string tone { get; set; }
    public bool retry { get; set; }
}

internal sealed class Reply {
    public Connection connection { get; set; }
    public string invitation { get; set; }
    public string room { get; set; }
    public string folder { get; set; }
    public string progress { get; set; }
    public bool camera { get; set; }
    public int connected { get; set; }
    public int reserved { get; set; }
    public string url { get; set; }
    public string problem { get; set; }
    public string error { get; set; }
    public bool confirm { get; set; }
}

internal sealed class Host : IDisposable {
    readonly JavaScriptSerializer json = new JavaScriptSerializer();
    readonly Process child;
    readonly StreamWriter input;
    Task<string> pending;
    readonly string edge, home;
    public readonly bool Portable;
    public bool Exited { get { return child.HasExited; } }

    public Host() {
        string root = AppDomain.CurrentDomain.BaseDirectory;
        Portable = File.Exists(Path.Combine(root, "portable.flag"));
        home = Portable ? Path.Combine(root, "Data") :
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Sled Storm", "Profiles");
        Directory.CreateDirectory(home);
        foreach (var location in new[] { Environment.SpecialFolder.ProgramFilesX86, Environment.SpecialFolder.ProgramFiles }) {
            string candidate = Path.Combine(Environment.GetFolderPath(location), @"Microsoft\Edge\Application\msedge.exe");
            if (File.Exists(candidate)) { edge = candidate; break; }
        }
        if (edge == null) throw new InvalidOperationException("Install Microsoft Edge to play on this PC.");
        var start = new ProcessStartInfo(Path.Combine(root, "node.exe"), @"server\src\windows-launcher.ts") {
            WorkingDirectory = root, UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardInput = true, RedirectStandardOutput = true, StandardOutputEncoding = new UTF8Encoding(false)
        };
        start.EnvironmentVariables.Remove("NODE_OPTIONS");
        start.EnvironmentVariables.Remove("NODE_PATH");
        start.EnvironmentVariables["SLED_SERVER_HOME"] = home;
        start.EnvironmentVariables["SLED_SERVER_RESOURCES"] = root;
        start.EnvironmentVariables["SLED_SERVER_CHROME"] = edge;
        child = Process.Start(start);
        input = new StreamWriter(child.StandardInput.BaseStream, new UTF8Encoding(false)) { AutoFlush = true };
    }

    public async Task<Reply> Ask(object command) {
        // A timeout doesn't revoke ownership. Drain the late reply before
        // sending anything else so it cannot answer a different command.
        if (pending != null) {
            if (!pending.IsCompleted) throw new TimeoutException("Waiting for the previous server request.");
            var late = pending;
            pending = null;
            await late.ConfigureAwait(false);
        }
        await input.WriteLineAsync(json.Serialize(command)).ConfigureAwait(false);
        var read = child.StandardOutput.ReadLineAsync();
        if (await Task.WhenAny(read, Task.Delay(180000)).ConfigureAwait(false) != read) {
            pending = read;
            throw new TimeoutException("The local server is taking longer than expected. The room is still running.");
        }
        var line = await read.ConfigureAwait(false);
        if (line == null) throw new IOException("Server closed. Check the runtime files and write access to the profile folder.");
        var reply = json.Deserialize<Reply>(line);
        if (reply.error != null) throw new InvalidOperationException(reply.error);
        return reply;
    }

    static Uri GameAddress(string link) {
        var url = new Uri(link, UriKind.Absolute);
        if (url.Scheme != "http" || url.Host != "127.0.0.1" || url.Port != 8000 || url.UserInfo.Length != 0 ||
            (url.AbsolutePath != "/solo" && !Regex.IsMatch(url.AbsolutePath, "^/join/[a-f0-9]{32}$")) ||
            url.Query.Length != 0 || url.Fragment.Length != 0)
            throw new InvalidOperationException("Unexpected local game address.");
        return url;
    }

    public void Play(string link, int player) {
        var profile = Path.Combine(home, "Player-" + player);
        var args = "--no-first-run --no-default-browser-check --disable-background-timer-throttling " +
            "--disable-renderer-backgrounding --disable-backgrounding-occluded-windows " +
            "--user-data-dir=\"" + profile + "\" --app=\"" + GameAddress(link).AbsoluteUri + "\"";
        using (Process.Start(new ProcessStartInfo(edge, args) { UseShellExecute = false })) { }
    }

    public async Task Smoke() {
        var state = await Ask(new { command = "status" });
        if (state.room != "off" || state.problem != null) throw new InvalidOperationException("Unexpected initial state.");
        var solo = await Ask(new { command = "solo" });
        using (var client = new WebClient { Proxy = null }) {
            var html = await client.DownloadStringTaskAsync(GameAddress(solo.url));
            if (!html.Contains("data-launcher=\"windows\"")) throw new InvalidDataException("Missing packaged client.");
        }
        await Ask(new { command = "quit" });
        if (!child.WaitForExit(10000) || child.ExitCode != 0) throw new IOException("Server did not exit cleanly.");
    }

    public void Dispose() {
        try { input.Close(); } catch (IOException) { }
        try {
            if (!child.WaitForExit(10000)) child.Kill();
        } catch (InvalidOperationException) { }
        child.Dispose();
    }
}
