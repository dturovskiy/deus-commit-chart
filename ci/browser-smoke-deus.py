"""DCC browser QA entrypoint for owner-admitted DEUS Run DC-0026 only.

No browser download, alternate executable, browser flags or fallback route.
The dispatcher remains the sole receipt authority; this guard is defense in depth.
"""
from pathlib import Path
import hashlib
import importlib.metadata
import os
import re
import sys

ROOT = Path(__file__).resolve().parents[1]
CHROME = Path("/opt/deus/toolchain/browsers/playwright/1.65.2/linux/x86_64/chromium-1255/chrome-linux64/chrome")
CHROME_SHA = "045558b2f167db04624e36d952496705418a85d87ff9b5fb55a8c40cc59201ae"
THEMES = ("github-compact", "github-light")


# The pinned Chromium reports sandbox state as structured table rows.
SANDBOX_REQUIRED = {
    "Layer 1 Sandbox": "Namespace",
    "PID namespaces": "Yes",
    "Network namespaces": "Yes",
    "Seccomp-BPF sandbox": "Yes",
}
SANDBOX_ADEQUATE = "You are adequately sandboxed."
SANDBOX_TIMEOUT_MS = 5000
SANDBOX_SNAPSHOT_JS = """() => ({
    rows: Array.from(document.querySelectorAll('tr'),
        row => Array.from(row.cells, cell => cell.innerText)),
    body: document.body?.innerText ?? ''
})"""
SANDBOX_READY_JS = """labels => {
    const status = (""" + SANDBOX_SNAPSHOT_JS + """)();
    const complete = labels.every(label => status.rows.some(
        row => row[0]?.trim() === label && row[1]?.trim()));
    const verdict = status.body.toLowerCase().includes('adequately sandboxed');
    return complete && verdict ? status : false;
}"""


def sandbox_status_valid(status):
    if not isinstance(status, dict):
        return False
    rows, body = status.get("rows"), status.get("body")
    if not isinstance(rows, list) or not isinstance(body, str):
        return False
    found = {}
    for row in rows:
        if not isinstance(row, list) or not all(isinstance(cell, str) for cell in row):
            return False
        if not row or row[0].strip() not in SANDBOX_REQUIRED:
            continue
        label = row[0].strip()
        if len(row) != 2 or label in found:
            return False
        found[label] = row[1].strip()
    verdicts = [line.strip() for line in body.splitlines()
                if "adequately sandboxed" in line.casefold()]
    return found == SANDBOX_REQUIRED and verdicts == [SANDBOX_ADEQUATE]


def verify_sandbox_status(page):
    # Wait for populated values and a verdict, not merely a visible label.
    # Evaluate the exact returned snapshot once, with fail-closed semantics.
    try:
        handle = page.wait_for_function(
            SANDBOX_READY_JS, arg=list(SANDBOX_REQUIRED), timeout=SANDBOX_TIMEOUT_MS)
        try:
            status = handle.json_value()
        finally:
            handle.dispose()
    except Exception as exc:
        try:
            status = page.evaluate(SANDBOX_SNAPSHOT_JS)
        except Exception as capture_error:
            status = {"capture_error": str(capture_error)}
        raise RuntimeError(f"Native Chromium sandbox status incomplete: {status!r}") from exc
    if not sandbox_status_valid(status):
        raise RuntimeError(f"Native Chromium namespace/seccomp sandbox not verified: {status!r}")


def require_native_context():
    cg = Path("/proc/self/cgroup").read_text().strip()
    status = Path("/proc/self/status").read_text().splitlines()
    if (os.getuid() != 1000 or "NoNewPrivs:\t1" not in status
            or not re.fullmatch(r"0::/system.slice/deus-run-browser@.+\.service", cg)):
        raise RuntimeError("DC-0026 native browser placement required; no fallback")


def main():
    if len(sys.argv) != 1 or Path.cwd() != ROOT:
        raise RuntimeError("Use exact DCC cwd and entrypoint without arguments")
    require_native_context()
    if importlib.metadata.version("playwright") != "1.65.2":
        raise RuntimeError("Shared Toolchain Playwright 1.65.2 required")
    with CHROME.open("rb") as f:
        if hashlib.file_digest(f, "sha256").hexdigest() != CHROME_SHA:
            raise RuntimeError("Protected Chromium digest mismatch")
    from playwright.sync_api import sync_playwright
    scenario = (ROOT / "ci/browser-scenario.js").read_text()
    fixtures = ROOT / ".tmp/browser-qa-fixtures"
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=str(CHROME), headless=True,
                                     chromium_sandbox=True)
        try:
            page = browser.new_page()
            page.goto("chrome://sandbox", wait_until="load")
            verify_sandbox_status(page)
            print("SANDBOX_PASS: namespace and seccomp; " + browser.version, flush=True)
            page.close()
            for theme in THEMES:
                target = fixtures / theme / "index.html"
                if not target.is_file() or target.resolve() != target:
                    raise RuntimeError("Missing or redirected fixture: " + theme)
                errors, remote = [], []
                for mobile in (False, True):
                    context = browser.new_context(
                        viewport={"width": 390 if mobile else 1280, "height": 844 if mobile else 800},
                        is_mobile=mobile, device_scale_factor=1)
                    try:
                        page = context.new_page()
                        page.on("pageerror", lambda err: errors.append(str(err)))
                        page.on("console", lambda msg: errors.append(msg.text) if msg.type == "error" else None)
                        page.on("request", lambda req: remote.append(req.url) if re.match(r"https?://", req.url, re.I) else None)
                        page.goto(target.as_uri() + ("#365d" if mobile else ""), wait_until="load")
                        page.wait_for_function("document.querySelector('#stat-total')?.textContent === '3'")
                        phase = "mobile" if mobile else "desktop"
                        result = page.evaluate("(" + scenario + ")(" + repr(phase) + "," + repr(theme) + ")")
                        if result != phase + ":" + theme:
                            raise RuntimeError("Scenario did not complete")
                        if mobile:
                            page.keyboard.press("Enter")
                            result = page.evaluate("(" + scenario + ")('keyboard'," + repr(theme) + ")")
                            if result != "keyboard:" + theme:
                                raise RuntimeError("Keyboard scenario did not complete")
                    finally:
                        context.close()
                if errors or remote:
                    raise RuntimeError(f"{theme}: browser errors={errors!r}, remote requests={remote!r}")
                print("REAL_BROWSER_PASS: " + theme, flush=True)
        finally:
            browser.close()


if __name__ == "__main__":
    main()
