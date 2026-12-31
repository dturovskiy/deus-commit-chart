"""Offline structured Chromium sandbox verdict regression tests."""
import copy
import importlib.util
from pathlib import Path
import unittest
from unittest.mock import Mock

SCRIPT = Path(__file__).resolve().parents[1] / "ci" / "browser-smoke-deus.py"
SPEC = importlib.util.spec_from_file_location("dcc_browser_smoke", SCRIPT)
RUNNER = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(RUNNER)

# Observed table schema of the admitted Chromium; no external dependencies.
ROWS = [
    ["Layer 1 Sandbox", "Namespace"],
    ["PID namespaces", "Yes"],
    ["Network namespaces", "Yes"],
    ["Seccomp-BPF sandbox", "Yes"],
    ["Seccomp-BPF sandbox supports TSYNC", "Yes"],
    ["Ptrace Protection with Yama LSM (Broker)", "Yes"],
    ["Ptrace Protection with Yama LSM (Non-broker)", "No"],
]
BANNER = "You are adequately sandboxed."


def sample():
    return {"rows": copy.deepcopy(ROWS), "body": "Sandbox Status\n" + BANNER}


class SandboxVerdictTests(unittest.TestCase):
    def test_native_schema_and_reordered_rows(self):
        value = sample()
        self.assertTrue(RUNNER.sandbox_status_valid(value))
        value["rows"].reverse()
        self.assertTrue(RUNNER.sandbox_status_valid(value))

    def test_every_required_row_is_mandatory(self):
        for label in RUNNER.SANDBOX_REQUIRED:
            with self.subTest(label=label):
                value = sample()
                value["rows"] = [row for row in value["rows"] if row[0] != label]
                self.assertFalse(RUNNER.sandbox_status_valid(value))

    def test_every_required_row_is_unique(self):
        for label, expected in RUNNER.SANDBOX_REQUIRED.items():
            for duplicate in (expected, "No"):
                with self.subTest(label=label, duplicate=duplicate):
                    value = sample()
                    value["rows"].append([label, duplicate])
                    self.assertFalse(RUNNER.sandbox_status_valid(value))

    def test_negative_unknown_blank_and_wrong_layer(self):
        for label in RUNNER.SANDBOX_REQUIRED:
            for invalid in ("No", "Unknown", "", "SUID"):
                with self.subTest(label=label, invalid=invalid):
                    value = sample()
                    next(row for row in value["rows"] if row[0] == label)[1] = invalid
                    self.assertFalse(RUNNER.sandbox_status_valid(value))

    def test_malformed_required_rows(self):
        for label, expected in RUNNER.SANDBOX_REQUIRED.items():
            for replacement in ([label], [label, expected, "No"], [label, True]):
                with self.subTest(replacement=replacement):
                    value = sample()
                    value["rows"] = [replacement if row[0] == label else row
                                     for row in value["rows"]]
                    self.assertFalse(RUNNER.sandbox_status_valid(value))

    def test_similar_seccomp_label_cannot_substitute(self):
        value = sample()
        value["rows"] = [row for row in value["rows"] if row[0] != "Seccomp-BPF sandbox"]
        value["rows"].append(["Seccomp-BPF sandbox alternative", "Yes"])
        self.assertFalse(RUNNER.sandbox_status_valid(value))

    def test_exact_unambiguous_adequate_banner(self):
        for body in ("", "You are not adequately sandboxed.",
                     "prefix " + BANNER, BANNER + "\n" + BANNER,
                     BANNER + "\nYou are not adequately sandboxed."):
            with self.subTest(body=body):
                value = sample()
                value["body"] = body
                self.assertFalse(RUNNER.sandbox_status_valid(value))

    def test_wrong_status_types_fail_closed(self):
        for value in (None, {}, [], {"rows": ROWS, "body": None},
                      {"rows": "invalid", "body": BANNER}):
            self.assertFalse(RUNNER.sandbox_status_valid(value))

    def test_wait_uses_one_snapshot_and_bounded_timeout(self):
        page, handle = Mock(), Mock()
        page.wait_for_function.return_value = handle
        handle.json_value.return_value = sample()
        RUNNER.verify_sandbox_status(page)
        page.wait_for_function.assert_called_once_with(
            RUNNER.SANDBOX_READY_JS, arg=list(RUNNER.SANDBOX_REQUIRED),
            timeout=RUNNER.SANDBOX_TIMEOUT_MS)
        handle.dispose.assert_called_once()
        page.evaluate.assert_not_called()

    def test_complete_negative_status_reports_values(self):
        page, handle = Mock(), Mock()
        page.wait_for_function.return_value = handle
        value = sample()
        value["rows"][3][1] = "No"
        handle.json_value.return_value = value
        with self.assertRaisesRegex(RuntimeError, r"Seccomp-BPF sandbox.*No"):
            RUNNER.verify_sandbox_status(page)
        handle.dispose.assert_called_once()

    def test_incomplete_timeout_is_failure_even_if_later_sample_is_positive(self):
        page = Mock()
        page.wait_for_function.side_effect = TimeoutError("incomplete")
        page.evaluate.return_value = sample()
        with self.assertRaisesRegex(RuntimeError, "status incomplete.*Layer 1 Sandbox"):
            RUNNER.verify_sandbox_status(page)
        page.evaluate.assert_called_once_with(RUNNER.SANDBOX_SNAPSHOT_JS)

    def test_incomplete_and_capture_error_are_failure(self):
        page = Mock()
        page.wait_for_function.side_effect = TimeoutError("incomplete")
        page.evaluate.side_effect = RuntimeError("capture unavailable")
        with self.assertRaisesRegex(RuntimeError, "capture unavailable"):
            RUNNER.verify_sandbox_status(page)


if __name__ == "__main__":
    unittest.main()
