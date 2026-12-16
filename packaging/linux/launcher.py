"""GTK front end for the launcher's local JSON-lines host."""
import fcntl
import http.client
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import threading

ROOT = Path(__file__).resolve().parent
BROWSERS = ("/usr/bin/google-chrome-stable", "/usr/bin/google-chrome", "/usr/bin/chromium")


def data_home(env):
    base = Path(env.get("XDG_DATA_HOME", ""))
    return (base if base.is_absolute() else Path.home() / ".local/share") / "sled-storm"


def lock_home(home):
    home.mkdir(mode=0o700, parents=True, exist_ok=True)
    stream = (home / "launcher.lock").open("a")
    try:
        fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        stream.close()
        raise
    return stream


def player_args(home, player, url):
    if (type(player) is not int or player not in range(1, 5) or
            not re.fullmatch(r"http://127\.0\.0\.1:8000/(solo|join/[0-9a-f]{32})", url)):
        raise ValueError("Invalid local game address or player profile.")
    return ["--no-first-run", "--no-default-browser-check",
            "--disable-background-timer-throttling", "--disable-renderer-backgrounding",
            "--disable-backgrounding-occluded-windows", f"--user-data-dir={home}/Player-{player}",
            "--app=" + url]


def request(ask, command, folder=None, camera=True, unlocked=True, confirmed=False):
    if confirmed:
        if command not in ("quit", "stop"):
            raise ValueError("Unexpected confirmation")
        return ask({"command": command, "force": True})
    if command in ("configure", "start"):
        reply = ask({"command": "configure", "folder": folder,
                     "options": {"camera": camera, "progress": "all" if unlocked else "original"}})
        if command == "configure":
            return reply
    return ask({"command": command})


def join_label(room):
    return {"open": "Join room", "restoring": "Reconnect"}.get(room)


class Host:
    def __init__(self, home, browser):
        self.home, self.browser = home, browser
        env = dict(os.environ, SLED_SERVER_HOME=str(home), SLED_SERVER_RESOURCES=str(ROOT),
                   SLED_SERVER_CHROME=browser)
        self.child = subprocess.Popen([ROOT / "node", ROOT / "server/src/windows-launcher.ts"],
                                      cwd=ROOT, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                      encoding="utf-8")

    def ask(self, message):
        self.child.stdin.write(json.dumps(message) + "\n")
        self.child.stdin.flush()
        line = self.child.stdout.readline()
        if not line:
            raise BrokenPipeError("The local server stopped.")
        reply = json.loads(line)
        if "error" in reply:
            raise ValueError(reply["error"])
        return reply

    def close(self):
        self.child.stdin.close()
        if self.child.wait(timeout=15) != 0:
            raise RuntimeError("The local server did not exit cleanly.")

    def play(self, player, url, report):
        args = player_args(self.home, player, url)
        child = subprocess.Popen([self.browser, *args], cwd=self.home, stdin=subprocess.DEVNULL,
                                 stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

        def watch():
            if child.wait() != 0:
                report("The game browser stopped unexpectedly. Check your native Chrome or Chromium installation.")

        threading.Thread(target=watch, daemon=True).start()


def check_solo(url):
    if url != "http://127.0.0.1:8000/solo":
        raise ValueError("Unexpected solo URL")
    connection = http.client.HTTPConnection("127.0.0.1", 8000, timeout=10)
    try:
        connection.request("GET", "/solo")
        reply = connection.getresponse()
        if reply.status != 200 or b'data-launcher="linux"' not in reply.read():
            raise ValueError("Missing Linux client")
    finally:
        connection.close()


def dialog(parent, text, confirm=False):
    box = Gtk.MessageDialog(transient_for=parent, modal=True, text=text,
                            message_type=Gtk.MessageType.WARNING if confirm else Gtk.MessageType.ERROR,
                            buttons=Gtk.ButtonsType.YES_NO if confirm else Gtk.ButtonsType.CLOSE)
    box.set_default_response(Gtk.ResponseType.NO if confirm else Gtk.ResponseType.CLOSE)
    answer = box.run()
    box.destroy()
    return answer == Gtk.ResponseType.YES


class Window:
    def __init__(self, host, smoke):
        self.host, self.smoke = host, smoke
        self.busy = self.pending = self.folder = None
        self.initial, self.failed = True, False
        self.window = Gtk.Window(title="Sled Storm")
        self.window.set_icon_from_file(str(ROOT / "sled-storm.png"))
        self.window.set_position(Gtk.WindowPosition.CENTER)
        self.window.set_default_size(546, -1)
        self.window.connect("delete-event", self.on_close)
        self.grid = Gtk.Grid(column_spacing=12, row_spacing=14, margin=22)
        self.window.add(self.grid)

        def put(widget, col, row, width=1):
            self.grid.attach(widget, col, row, width, 1)
            return widget

        title = put(Gtk.Label(xalign=0), 0, 0, 3)
        title.set_markup('<span size="xx-large" weight="bold">Sled Storm</span>')
        self.profile = put(Gtk.ComboBoxText(), 3, 0)
        for i in range(1, 5):
            self.profile.append_text(f"Player {i}")
        self.profile.set_active(0)
        put(Gtk.Label(label="Game folder  ·  CUE and BIN tracks", xalign=0), 0, 1, 4)
        self.path = put(Gtk.Entry(editable=False, hexpand=True, placeholder_text="Choose a folder for local rooms"), 0, 2, 3)
        self.browse = put(Gtk.Button(label="Choose…"), 3, 2)
        self.browse.connect("clicked", self.choose)
        put(Gtk.Label(label="PAL room settings", xalign=0), 0, 3, 4)
        self.camera = put(Gtk.CheckButton(label="Personal cameras"), 0, 4, 2)
        self.unlock = put(Gtk.CheckButton(label="Unlock all content"), 2, 4, 2)
        self.buttons = {}
        for col, (cmd, label) in enumerate([("solo", "Solo"), ("start", "Start room"),
                                           ("join", "Join room"), ("stop", "Stop room")]):
            button = put(Gtk.Button(label=label, hexpand=True), col, 5)
            button.connect("clicked", lambda _, action=cmd: self.run(action))
            self.buttons[cmd] = button
        self.buttons["solo"].get_style_context().add_class("suggested-action")
        self.state = put(Gtk.Label(xalign=0, label="Starting local server…"), 0, 6, 4)
        self.detail = put(Gtk.Label(xalign=0, wrap=True, max_width_chars=62), 0, 7, 4)
        self.connection = put(Gtk.Label(xalign=0), 0, 8, 4)
        self.note = put(Gtk.Label(xalign=0, wrap=True, max_width_chars=62), 0, 9, 4)
        for col, (cmd, label) in enumerate([("invite", "Copy Invite"), ("retry", "Retry Connection"), ("details", "Details")]):
            button = put(Gtk.Button(label=label), col, 10)
            button.set_no_show_all(True)
            if cmd == "details":
                button.connect("clicked", lambda _: dialog(self.window, self.reason))
            else:
                button.connect("clicked", lambda _, action=cmd: self.run(action))
            self.buttons[cmd] = button

    def choose(self, _):
        picker = Gtk.FileChooserDialog(title="Choose game folder", transient_for=self.window,
                                       action=Gtk.FileChooserAction.SELECT_FOLDER)
        picker.add_buttons("Cancel", Gtk.ResponseType.CANCEL, "Select", Gtk.ResponseType.OK)
        folder = picker.get_filename() if picker.run() == Gtk.ResponseType.OK else None
        picker.destroy()
        if folder:
            self.run("configure", folder)

    def update(self, reply):
        if self.initial:
            self.camera.set_active(reply["camera"])
            self.unlock.set_active(reply["progress"] == "all")
            self.initial = False
        self.folder = reply["folder"]
        self.path.set_text(self.folder or "")
        room = reply["room"]
        idle = room == "off"
        for widget in [self.camera, self.unlock, self.browse]:
            widget.set_sensitive(idle)
        self.buttons["start"].set_sensitive(idle and bool(self.folder))
        self.buttons["join"].set_sensitive(bool(join_label(room)))
        self.buttons["join"].set_label(join_label(room) or "Join room")
        self.buttons["stop"].set_sensitive(not idle)
        self.state.set_text("Local room closed" if idle else
                            f"Room {room}   ·   {reply['connected']} connected   ·   {reply['reserved']} reserved")
        hint = "Choose a different player profile for each window."
        if idle:
            hint = "Solo can also open your game files in the browser."
        if room == "restoring":
            hint = "Reconnect with the profile that loaded the save."
        link = reply.get("connection") or {}
        self.reason = reply.get("problem")
        self.detail.set_text(hint if link else self.reason or hint)
        tone = link.get("tone")
        color = {"ready": "#27ae60", "failed": "#e04b43", "local": "#ea8623"}.get(tone, "#c89917")
        dot = f'<span foreground="{color}">●</span> ' if tone else ""
        self.connection.set_markup(dot + GLib.markup_escape_text(link.get("headline", "")))
        self.note.set_text(link.get("note", ""))
        self.buttons["invite"].set_visible(tone == "ready")
        self.buttons["retry"].set_visible(bool(link.get("retry")))
        self.buttons["details"].set_visible(bool(link and self.reason))

    def on_close(self, *_):
        self.run("quit")
        return True

    def poll(self):
        if not self.busy:
            self.run("status")
        return True

    def run(self, command, folder=None, confirmed=False):
        if self.busy:
            if command == "quit" or (self.busy == "status" and not self.pending):
                self.pending = (command, folder)
            return
        self.busy = command
        if command != "status" or self.initial:
            self.grid.set_sensitive(False)
        if command in ("start", "solo"):
            self.state.set_text("Preparing game files…")
        args = (folder or self.folder, self.camera.get_active(), self.unlock.get_active(), confirmed)

        def work():
            try:
                reply = request(self.host.ask, command, *args)
                if self.smoke and command == "solo":
                    check_solo(reply["url"])
                GLib.idle_add(self.finish, command, reply, None)
            except Exception as error:
                GLib.idle_add(self.finish, command, None, error)

        threading.Thread(target=work, daemon=True).start()

    def finish(self, command, reply, error):
        try:
            if error:
                raise error
            if reply["confirm"]:
                if self.smoke:
                    raise RuntimeError("Unexpected active room")
                if dialog(self.window, "Players or a save restoration are active. End this room?", True):
                    self.busy = None
                    self.pending = None
                    self.run(command, confirmed=True)
                    return
            elif command == "quit":
                Gtk.main_quit()
                return
            elif reply.get("url") and not self.smoke:
                self.host.play(self.profile.get_active() + 1, reply["url"],
                               lambda message: GLib.idle_add(dialog, self.window, message))
            self.update(reply)
            if command == "invite":
                clipboard = Gtk.Clipboard.get(Gdk.SELECTION_CLIPBOARD)
                clipboard.set_text(reply["invitation"], -1)
                clipboard.store()
                self.note.set_text("Invite link copied.")
        except Exception as exc:
            if self.smoke or self.initial or isinstance(exc, BrokenPipeError) or self.host.child.poll() is not None:
                self.failed = True
                if self.smoke:
                    print(exc, file=sys.stderr)
                else:
                    dialog(self.window, str(exc))
                Gtk.main_quit()
                return
            dialog(self.window, str(exc))
        self.busy = None
        self.grid.set_sensitive(True)
        if self.smoke:
            self.run("solo" if command == "status" else "quit")
        elif self.pending:
            action, self.pending = self.pending, None
            self.run(*action)


def main(smoke):
    os.umask(0o077)
    home = data_home(os.environ)
    browser = next((path for path in BROWSERS if os.access(path, os.X_OK)), None)
    if not browser:
        raise RuntimeError("Install Google Chrome or native Chromium in /usr/bin, then reopen Sled Storm.")
    try:
        lock = lock_home(home)
    except BlockingIOError:
        raise RuntimeError("Sled Storm is already running. Use the existing launcher window.") from None
    with lock:
        host = Host(home, browser)
        try:
            ui = Window(host, smoke)
            ui.window.show_all()
            ui.run("status")
            if not smoke:
                GLib.timeout_add_seconds(2, ui.poll)
            Gtk.main()
            return int(ui.failed)
        finally:
            host.close()


if __name__ == "__main__":
    try:
        import gi
        gi.require_version("Gtk", "3.0")
        from gi.repository import Gdk, GLib, Gtk
    except (ImportError, ValueError):
        sys.exit("Install python3-gi and gir1.2-gtk-3.0 for the system Python 3.")
    smoke = sys.argv[1:] == ["--smoke"]
    try:
        sys.exit(main(smoke))
    except Exception as exc:
        if smoke:
            raise
        dialog(None, str(exc))
        sys.exit(1)
