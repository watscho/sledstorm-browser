import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import launcher as app


class Launcher(unittest.TestCase):
    def test_only_local_navigation(self):
        for url in ["http://localhost:8000/solo", "http://127.0.0.1:8000/solo#x",
                    "http://127.0.0.1:8000/join/../solo", "file:///solo",
                    "http://127.0.0.1:8000/solo\n", "http://127.0.0.1:8000/join/1234"]:
            with self.assertRaises(ValueError):
                app.player_args(Path("/tmp"), 1, url)

    def test_profiles(self):
        home = app.data_home({"XDG_DATA_HOME": "/tmp/Игрок 1"})
        self.assertEqual(home, Path("/tmp/Игрок 1/sled-storm"))
        self.assertEqual(app.data_home({"XDG_DATA_HOME": "relative"}), app.data_home({}))
        for player in [1, 2, 3, 4]:
            url = "http://127.0.0.1:8000/" + ("solo" if player == 1 else "join/" + "a" * 32)
            args = app.player_args(home, player, url)
            self.assertIn(f"--user-data-dir={home}/Player-{player}", args)
            self.assertIn("--app=" + url, args)
            self.assertIn("--disable-background-timer-throttling", args)
            self.assertNotIn("--no-sandbox", args)
        for value in [False, 0, 5, "1/../"]:
            with self.assertRaises(ValueError):
                app.player_args(home, value, url)

    def test_exclusive_across_formats(self):
        with tempfile.TemporaryDirectory() as work:
            home = Path(work) / "data"
            with app.lock_home(home):
                with self.assertRaises(BlockingIOError):
                    app.lock_home(home)
            with app.lock_home(home):
                self.assertEqual(home.stat().st_mode & 0o077, 0)

    def test_configure_before_start(self):
        ask = Mock(return_value={"confirm": False})
        app.request(ask, "start", "/Игры", True, False)
        self.assertEqual(ask.call_args_list[0].args[0], {"command": "configure", "folder": "/Игры",
                         "options": {"camera": True, "progress": "original"}})
        self.assertEqual(ask.call_args_list[1].args[0], {"command": "start"})
        ask.reset_mock()
        ask.side_effect = ValueError("Invalid folder")
        with self.assertRaises(ValueError):
            app.request(ask, "start", "/Игры", True, True)
        self.assertEqual(ask.call_count, 1)

    def test_no_automatic_disconnect(self):
        for command in ["quit", "stop"]:
            ask = Mock(return_value={"confirm": True})
            self.assertTrue(app.request(ask, command)["confirm"])
            ask.assert_called_once_with({"command": command})
            app.request(ask, command, confirmed=True)
            ask.assert_called_with({"command": command, "force": True})
        with self.assertRaises(ValueError):
            app.request(ask, "join", confirmed=True)

    def test_restoring(self):
        self.assertEqual(app.join_label("restoring"), "Reconnect")
        self.assertEqual(app.join_label("open"), "Join room")
        self.assertIsNone(app.join_label("off"))

    def test_browser_launch_failure_is_reported_once(self):
        host = app.Host.__new__(app.Host)
        host.browser = "/usr/bin/chromium"
        host.home = Path("/tmp/profile")
        for code in (1, 0):
            report = Mock()
            with patch.object(app.subprocess, "Popen") as start, patch.object(app.threading, "Thread") as thread:
                start.return_value.wait.return_value = code
                host.play(1, "http://127.0.0.1:8000/solo", report)
                thread.call_args.kwargs["target"]()
            self.assertEqual(report.call_count, int(code != 0))


if __name__ == "__main__":
    unittest.main()
