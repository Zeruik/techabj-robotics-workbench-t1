"""Lifecycle safety tests; no real process is signalled."""
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

SPEC = importlib.util.spec_from_file_location("workbench_launcher", Path(__file__).resolve().parents[1] / "run.py")
launcher = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(launcher)


class LauncherTests(unittest.TestCase):
    def setUp(self):
        self.state = {"schema": 1, "pid": 1234, "port": 5173,
                      "url": "http://127.0.0.1:5173/", "vite": str(launcher.VITE),
                      "creation_id": "unique-start-identity"}
        self.argv = ["node", str(launcher.VITE), "--host", "127.0.0.1", "--port", "5173", "--strictPort"]

    def test_rejects_untrusted_state_values(self):
        for value in [None, [], {}, {**self.state, "pid": True}, {**self.state, "pid": "1234"},
                      {**self.state, "port": 70000}, {**self.state, "creation_id": ""},
                      {**self.state, "vite": str(launcher.VITE.parent / "other.js")},
                      {**self.state, "url": "https://example.org/"},
                      {**self.state, "url": "http://127.0.0.1:5173/?redirect=anything"}]:
            with self.subTest(value=value):
                self.assertIsNone(launcher.validate_state(value))
        self.assertEqual(launcher.validate_state(self.state), self.state)

    def test_rejects_non_local_urls_before_network(self):
        with patch.object(launcher.HTTP, "open") as open_url:
            for url in ["file:///tmp/test", "http://localhost:5173/", "http://127.0.0.1@elsewhere:5173/",
                        "http://127.0.0.1:5173/other", "http://127.0.0.1:bad", None]:
                self.assertFalse(launcher.probe(url))
            open_url.assert_not_called()

    def test_rejects_external_redirect_before_network(self):
        with self.assertRaises(launcher.urllib.error.URLError):
            launcher.LocalRedirectHandler().redirect_request(None, None, 302, "", {}, "https://example.org/")

    def test_exact_project_and_process_identity_are_required(self):
        with patch.object(launcher, "process_info", return_value={"argv": self.argv, "creation_id": self.state["creation_id"]}):
            self.assertTrue(launcher.process_matches(1234, self.state))
        for info in [{"argv": self.argv, "creation_id": "reused-pid"},
                     {"argv": ["node", str(launcher.VITE) + ".backup", *self.argv[2:]], "creation_id": self.state["creation_id"]},
                     {"argv": [*self.argv[:3], "0.0.0.0", *self.argv[4:]], "creation_id": self.state["creation_id"]},
                     {"argv": self.argv + ["--open"], "creation_id": self.state["creation_id"]}, None]:
            with self.subTest(info=info), patch.object(launcher, "process_info", return_value=info):
                self.assertFalse(launcher.process_matches(1234, self.state))

    def test_corrupt_or_old_state_is_not_trusted(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(launcher, "STATE", Path(directory) / "state.json"):
            for content in ["not json", "null", "[]", '{"pid":1234,"url":"http://127.0.0.1:5173/"}']:
                launcher.STATE.write_text(content)
                self.assertIsNone(launcher.read_state())
            launcher.write_state(self.state)
            self.assertEqual(launcher.read_state(), self.state)

    def test_stop_never_signals_unverified_process(self):
        with patch.object(launcher, "read_state", return_value=self.state), \
             patch.object(launcher, "process_matches", return_value=False), \
             patch.object(launcher, "terminate_verified_process") as terminate:
            self.assertEqual(launcher.stop(), 0)
            terminate.assert_not_called()

    def test_failed_stop_keeps_record(self):
        with patch.object(launcher, "read_state", return_value=self.state), \
             patch.object(launcher, "process_matches", return_value=True), \
             patch.object(launcher, "terminate_verified_process", return_value=False), \
             patch.object(launcher, "STATE") as state_path:
            self.assertEqual(launcher.stop(), 5)
            state_path.unlink.assert_not_called()

    def test_successful_stop_requires_observed_exit(self):
        with patch.object(launcher, "read_state", return_value=self.state), \
             patch.object(launcher, "process_matches", return_value=True), \
             patch.object(launcher, "terminate_verified_process", return_value=True), \
             patch.object(launcher, "process_has_exited", side_effect=[False, True]) as exited, \
             patch.object(launcher.time, "sleep"), patch.object(launcher, "STATE") as state_path:
            self.assertEqual(launcher.stop(), 0)
            self.assertEqual(exited.call_count, 2)
            state_path.unlink.assert_called_once_with(missing_ok=True)

    def test_unknown_exit_keeps_record(self):
        with patch.object(launcher, "read_state", return_value=self.state), \
             patch.object(launcher, "process_matches", return_value=True), \
             patch.object(launcher, "terminate_verified_process", return_value=True), \
             patch.object(launcher, "process_has_exited", return_value=False), \
             patch.object(launcher.time, "sleep"), patch.object(launcher, "STATE") as state_path:
            self.assertEqual(launcher.stop(), 5)
            state_path.unlink.assert_not_called()

    def test_explicit_busy_port_does_not_silently_change(self):
        with patch.object(launcher, "port_available", return_value=False) as available:
            self.assertIsNone(launcher.choose_port(5200))
            available.assert_called_once_with(5200)
        with patch.object(launcher, "port_available", side_effect=[False, False, True]):
            self.assertEqual(launcher.choose_port(None), launcher.PORT + 2)

    def test_second_start_reuses_owned_server(self):
        with patch.object(launcher, "read_state", return_value=self.state), \
             patch.object(launcher, "process_matches", return_value=True), \
             patch.object(launcher, "probe", return_value=True), \
             patch.object(launcher, "VITE") as vite, \
             patch.object(launcher, "NODE", "node"), patch.object(launcher.subprocess, "Popen") as spawn:
            vite.is_file.return_value = True
            self.assertEqual(launcher.start(False), 0)
            spawn.assert_not_called()


if __name__ == "__main__":
    unittest.main()
