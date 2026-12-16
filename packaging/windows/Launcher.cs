using System;
using System.Drawing;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

internal sealed class Launcher : Form {
    readonly Host host;
    readonly ComboBox player = new ComboBox { DropDownStyle = ComboBoxStyle.DropDownList };
    readonly TextBox folder = new TextBox { ReadOnly = true };
    readonly CheckBox camera = new CheckBox { Text = "Personal cameras", Checked = true };
    readonly CheckBox unlocked = new CheckBox { Text = "Unlock all tracks", Checked = true };
    readonly Button choose = new Button { Text = "Browse..." }, solo = new Button { Text = "Play solo" },
        start = new Button { Text = "Start room" }, join = new Button { Text = "Join room" },
        stop = new Button { Text = "Stop room" };
    readonly Button invite = new Button { Text = "Copy Invite", Visible = false },
        retry = new Button { Text = "Retry Connection", Visible = false },
        details = new Button { Text = "Details", Visible = false };
    readonly Label connection = new Label(), note = new Label();
    string reason;
    readonly Label state = new Label(), detail = new Label();
    readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer { Interval = 2000 };
    readonly SemaphoreSlim gate = new SemaphoreSlim(1);
    bool closing, initial = true;

    void Place(Control control, int x, int y, int width, int height) {
        control.SetBounds(x, y, width, height);
        Controls.Add(control);
    }

    public Launcher(Host service) {
        host = service;
        Text = "Sled Storm" + (host.Portable ? "  /  Portable" : "");
        Icon = System.Drawing.Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        Font = new Font("Segoe UI", 10);
        AutoScaleDimensions = new SizeF(96, 96);
        AutoScaleMode = AutoScaleMode.Dpi;
        ClientSize = new Size(530, 468);
        FormBorderStyle = FormBorderStyle.FixedSingle;
        MaximizeBox = false;
        StartPosition = FormStartPosition.CenterScreen;
        BackColor = Color.FromArgb(245, 248, 252);
        ForeColor = Color.FromArgb(20, 45, 70);
        Place(new Label { Text = "SLED STORM", Font = new Font("Segoe UI", 19, FontStyle.Bold) }, 20, 14, 273, 44);
        Place(player, 321, 22, 185, 32);
        for (int i = 1; i <= 4; i++) player.Items.Add("Player profile " + i);
        player.SelectedIndex = 0;
        Place(new Label { Text = "Game folder  /  CUE and BIN tracks" }, 24, 72, 460, 24);
        Place(folder, 24, 99, 375, 30);
        Place(choose, 405, 96, 101, 32);
        Place(new Label { Text = "PAL room settings", Font = new Font(Font, FontStyle.Bold) }, 24, 149, 460, 24);
        Place(camera, 24, 172, 224, 29);
        Place(unlocked, 260, 172, 240, 29);
        Place(solo, 24, 215, 113, 40);
        Place(start, 147, 215, 113, 40);
        Place(join, 270, 215, 113, 40);
        Place(stop, 393, 215, 113, 40);
        solo.FlatStyle = FlatStyle.Flat;
        solo.BackColor = Color.FromArgb(0, 94, 170);
        solo.ForeColor = Color.White;
        Place(state, 24, 269, 482, 26);
        Place(detail, 24, 296, 482, 46);
        Place(connection, 24, 341, 482, 24);
        connection.Font = new Font(Font, FontStyle.Bold);
        Place(note, 24, 366, 482, 46);
        Place(invite, 24, 416, 155, 36);
        Place(retry, 24, 416, 155, 36);
        Place(details, 190, 416, 100, 36);
        invite.Click += async (s, e) => await Run("invite");
        retry.Click += async (s, e) => await Run("retry");
        details.Click += (s, e) => MessageBox.Show(this, reason, "Connection details");
        choose.Click += async (s, e) => await Run("browse");
        solo.Click += async (s, e) => await Run("solo");
        start.Click += async (s, e) => await Run("start");
        join.Click += async (s, e) => await Run("join");
        stop.Click += async (s, e) => await Run("stop");
        Shown += async (s, e) => await Run("status");
        timer.Tick += async (s, e) => await Run("status");
        FormClosing += (s, e) => {
            if (closing) return;
            e.Cancel = true;
            BeginInvoke(new Action(async () => await Run("quit")));
        };
        FormClosed += (s, e) => timer.Dispose();
    }

    object Settings(string path) {
        return new { command = "configure", folder = path,
            options = new { camera = camera.Checked, progress = unlocked.Checked ? "all" : "original" } };
    }

    void UpdateState(Reply reply) {
        if (initial) {
            camera.Checked = reply.camera;
            unlocked.Checked = reply.progress == "all";
            initial = false;
        }
        folder.Text = reply.folder ?? "";
        bool idle = reply.room == "off";
        choose.Enabled = camera.Enabled = unlocked.Enabled = idle;
        start.Enabled = idle && folder.Text.Length != 0;
        join.Enabled = reply.room == "open" || reply.room == "restoring";
        join.Text = reply.room == "restoring" ? "Reconnect" : "Join room";
        stop.Enabled = !idle;
        state.Text = idle ? "Local room closed" : String.Format("Room {0}    /    {1} connected    /    {2} reserved",
            reply.room, reply.connected, reply.reserved);
        var link = reply.connection;
        reason = reply.problem;
        connection.Text = link == null ? "" : link.headline;
        connection.ForeColor = link == null ? ForeColor : link.tone == "ready" ? Color.DarkGreen :
            link.tone == "failed" ? Color.Firebrick : Color.SaddleBrown;
        note.Text = link == null ? "" : link.note;
        invite.Visible = link != null && link.tone == "ready";
        retry.Visible = link != null && link.retry;
        details.Visible = link != null && reason != null;
        detail.Text = (link == null ? reply.problem : null) ?? (reply.room == "restoring" ? "Reconnect with the profile that loaded the save." :
            idle ? "Solo can also load your game files in the browser." :
            "Choose a different profile for each player, then click Join room.");
    }

    async Task Run(string command) {
        await gate.WaitAsync();
        if (closing) { gate.Release(); return; }
        timer.Stop();
        bool polling = command == "status";
        if (!polling || initial) Enabled = false;
        try {
            if (host.Exited && command == "quit") { closing = true; return; }
            Reply reply;
            if (command == "browse") {
                using (var dialog = new FolderBrowserDialog { Description = "Select your game folder", ShowNewFolderButton = false }) {
                    if (dialog.ShowDialog(this) != DialogResult.OK) return;
                    reply = await host.Ask(Settings(dialog.SelectedPath));
                }
            } else {
                if (command == "start" || command == "solo") state.Text = "Preparing game files...";
                if (command == "start") await host.Ask(Settings(folder.Text));
                reply = await host.Ask(new { command });
                if (reply.confirm) {
                    if (MessageBox.Show(this, "Players or a save restoration are still active. End this room?",
                        Text, MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) != DialogResult.Yes) return;
                    reply = await host.Ask(new { command, force = true });
                }
                if (command == "quit") { closing = true; return; }
                if (reply.url != null) host.Play(reply.url, player.SelectedIndex + 1);
            }
            UpdateState(reply);
            if (command == "invite") {
                Clipboard.SetText(reply.invitation);
                note.Text = "Invite link copied.";
            }
        } catch (Exception error) {
            if (polling) { invite.Visible = retry.Visible = details.Visible = false; connection.Text = note.Text = ""; state.Text = "Server unavailable"; detail.Text = error.Message; }
            else MessageBox.Show(this, error.Message, Text, MessageBoxButtons.OK, MessageBoxIcon.Error);
            if (command == "quit" && (host.Exited || MessageBox.Show(this, "Force quit and disconnect any players?",
                Text, MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) == DialogResult.Yes)) closing = true;
        } finally {
            Enabled = true;
            if (closing) Close();
            else if (!host.Exited) timer.Start();
            gate.Release();
        }
    }

    [STAThread]
    static int Main(string[] args) {
        bool smoke = args.Length == 1 && args[0] == "--smoke";
        try {
            bool first;
            using (var instance = new Mutex(true, @"Local\SledStormLauncher", out first)) {
                if (!first) throw new InvalidOperationException("Sled Storm is already running.");
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                using (var service = new Host()) {
                    if (smoke) service.Smoke().GetAwaiter().GetResult();
                    else Application.Run(new Launcher(service));
                }
                GC.KeepAlive(instance);
            }
            return 0;
        } catch (Exception error) {
            if (!smoke) MessageBox.Show(error.Message, "Sled Storm", MessageBoxButtons.OK, MessageBoxIcon.Error);
            else Console.Error.WriteLine(error.Message);
            return 1;
        }
    }
}
