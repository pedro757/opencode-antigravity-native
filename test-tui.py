"""Smoke-test the native composer and transcript in an isolated tmux server."""

import argparse
import base64
import json
from pathlib import Path
import shlex
import shutil
import subprocess
import tempfile
import time

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--checkout", help="Optional development checkout; defaults to the installed opencode")
mode = parser.add_mutually_exclusive_group()
mode.add_argument("--real-catalog", action="store_true", help="Discover only; never send a live prompt")
mode.add_argument("--subagent", choices=["enabled", "disabled", "override"], help="Test native delegation with mock agents")
mode.add_argument("--full-access", action="store_true", help="Test opt-in approval skipping and Plan isolation with a mock agent")
mode.add_argument("--fork", action="store_true", help="Test inherited context with a mock agent")
mode.add_argument("--features", action="store_true", help="Test Antigravity questions, native steering, and session controls")
mode.add_argument("--variants", action="store_true", help="Test explicit thinking levels and resetting to Default")
mode.add_argument("--selection", action="store_true", help="Test model selection across agents and worktrees")
mode.add_argument("--reload", action="store_true", help="Test sending a message after a server plugin hot reload")
mode.add_argument("--upgrades", action="store_true", help="Test 1.5.22-1.5.24 ACP upgrades: fork, multi-diff, -32002, modes, usage, cleanup, cmd, attach, auth, steps, workflow, url elicitation")
args = parser.parse_args()
here = Path(__file__).resolve().parent
workspace = tempfile.TemporaryDirectory(prefix="antigravity-native-test-", ignore_cleanup_errors=True)
project = Path(workspace.name)
config = project / "config"
config.mkdir()
if args.reload:
    copy = project / "plugin"
    shutil.copytree(here, copy, ignore=shutil.ignore_patterns(".git"))
    here = copy
directory = project
tmux = ["tmux", "-S", str(project / "tmux")]


def tm(*options):
    return subprocess.check_output([*tmux, *options], text=True)


def wait(text, present=True):
    deadline = time.monotonic() + 20
    screen = ""
    while time.monotonic() < deadline:
        screen = tm("capture-pane", "-p", "-t", "smoke")
        if (text in screen) == present:
            return screen
        time.sleep(0.15)
    raise AssertionError(f"Expected {text!r} (present={present}).\n{screen}")


def keys(*sequence):
    tm("send-keys", "-t", "smoke", *sequence)


def send(text):
    keys("-l", text)
    wait(text)
    keys("Enter")


def paste(text):
    subprocess.run([*tmux, "load-buffer", "-"], input=text, text=True, check=True)
    tm("paste-buffer", "-p", "-r", "-d", "-t", "smoke")


settings = {"plugins": [str(here)]}
if args.features:
    settings["plugins"].append(str(here / "fixtures/mock-parent"))
    settings["agents"] = {"title": {"model": "mock-parent/test"}}
if args.selection:
    settings["plugins"].append(str(here / "fixtures/mock-parent"))
    settings["model"] = "mock-parent/test"
    settings["agents"] = {"title": {"model": "mock-parent/test"}}
    directory = project / "project"
    worktree = project / "selection-worktree"
    subprocess.run(["git", "init", "-qb", "main", str(directory)], check=True)
    subprocess.run(
        ["git", "-C", str(directory), "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
         "commit", "-qm", "Initial commit", "--allow-empty"],
        check=True,
    )
    subprocess.run(["git", "-C", str(directory), "worktree", "add", "-qb", "selection", str(worktree)], check=True)
if args.upgrades:
    extra_dir = project / "extra-workspace"
    extra_dir.mkdir()
    clean_log = project / "clean.log"
    settings = {
        "plugins": [{
            "package": str(here),
            "options": {
                "mode": "accept-edits",
                "additionalDirectories": [str(extra_dir)],
                "systemPromptAppend": "OpenCode test append",
            },
        }],
    }
if args.full_access:
    settings = {
        "plugins": [{"package": str(here), "options": {"fullAccess": True}}],
        "agents": {"plan": {"model": "antigravity-acp/gemini-test"}},
    }
if args.subagent:
    settings = {
        "plugins": [
            {"package": str(here), "options": {"allowSubagents": args.subagent != "disabled"}},
            str(here / "fixtures/mock-parent"),
        ],
        "model": "mock-parent/test",
        "agents": {"antigravity": {
            "description": "Run a task with Antigravity",
            "mode": "subagent",
            "model": "antigravity-acp/gemini-test#high",
        }},
    }
env = {
    "OPENCODE_CONFIG_DIR": str(config),
    "OPENCODE_CONFIG_CONTENT": json.dumps(settings),
    "OPENCODE_DB": str(project / "opencode.db"),
    "XDG_DATA_HOME": str(project / "data"),
    "XDG_STATE_HOME": str(project / "state"),
}
activity_smoke = not any(value for name, value in vars(args).items() if name != "checkout")
if activity_smoke:
    env["OPENCODE_CLI_CONFIG_CONTENT"] = json.dumps({"session": {"verbosity": "low"}})
if not args.real_catalog:
    env["OPENCODE_ANTIGRAVITY_PATH"] = str(here / "fixtures/mock-agent.mjs")
if args.fork:
    env["AGY_MOCK_FORK"] = "1"
if args.features:
    env["AGY_MOCK_FEATURES"] = "1"
    (project / "test-attachment.txt").write_text("Fixture attachment contents\n")
if args.upgrades:
    env["AGY_MOCK_UPGRADES"] = "1"
    env["AGY_MOCK_CLEAN_LOG"] = str(clean_log)
program = ["bun", "run", "--cwd", args.checkout, "dev"] if args.checkout else ["opencode"]
command = ["env", *(f"{key}={value}" for key, value in env.items()), *program, "--standalone", str(directory)]
tm("new-session", "-d", "-s", "smoke", "-x", "126", "-y", "56" if activity_smoke else "39",
   shlex.join(command) + " || read -r _")
try:
    wait("ctrl+p")
    if args.subagent:
        wait("Mock parent model")
        send("Delegate to Antigravity with low" if args.subagent == "override" else "Delegate to Antigravity")
        wait("Parent received delegation error" if args.subagent == "disabled" else "Parent received Antigravity reply")
    else:
        send("/models")
        wait("Search models")
        keys("-l", "Gemini" if args.real_catalog else "Gemini test")
        wait("Google Antigravity")
        keys("Enter")
        wait("Select variant")
        keys("Enter")
        wait("Select variant", present=False)
    if args.reload:
        send("Before plugin reload")
        wait("Mock reply: Before plugin reload")
        entrypoint = here / "index.ts"
        entrypoint.write_text(entrypoint.read_text().replace('name: "Google Antigravity",', 'name: "Antigravity reloaded",'))
        wait("Gemini test Antigravity reloaded")
        send("After plugin reload")
        wait("Mock reply: After plugin reload")
    elif args.selection:
        send("/variants")
        wait("Select variant")
        keys("Up", "Enter")
        wait("Select variant", present=False)
        send("/worktrees")
        wait("selection-worktree")
        keys("-l", "selection-worktree")
        keys("Enter")
        wait(":selection")
        wait("Build · Gemini test Google Antigravity · xhigh")
        keys("BTab")
        wait("Plan · Gemini test Google Antigravity · xhigh")
        send("Check variant worktree")
        wait("ACP variant: gemini-test/xhigh")
        keys("BTab")
        wait("Build · Gemini test Google Antigravity · xhigh")
        send("Check variant agent")
        wait("ACP variant: gemini-test/xhigh (turn 2)")
        keys("-l", f"/cd {directory}")
        wait("/cd ")
        keys("Enter")
        if "/cd " in tm("capture-pane", "-p", "-t", "smoke"):
            keys("Enter")
        wait(":main")
        wait("ACP variant: gemini-test/xhigh (turn 2)")
        wait("Build · Gemini test Google Antigravity · xhigh")
        send("/models")
        wait("Search models")
        keys("-l", "Mock parent model")
        wait("Mock parent model")
        keys("Enter")
        wait("Search models", present=False)
        wait("Build · Mock parent model mock-parent")
        # Selecting a worktree opens a fresh composer. The destination still
        # remembers Gemini from earlier in this test.
        send("/worktrees")
        wait("selection-worktree")
        keys("-l", "selection-worktree")
        keys("Enter")
        wait(":selection")
        wait("Build · Mock parent model mock-parent")
        send("Ask the other provider")
        wait("Other provider answered")
    elif args.variants:
        send("/variants")
        wait("Select variant")
        keys("Down", "Down", "Enter")
        wait("Select variant", present=False)
        send("Check variant explicit")
        wait("ACP variant: gemini-test/high (turn 1)")
        wait("Gemini test Google Antigravity · high")
        wait("Last agy effort:", present=False)
        send("/variants")
        wait("Select variant")
        keys("Up", "Up", "Enter")
        wait("Select variant", present=False)
        send("Check variant default")
        wait("ACP variant: gemini-test/low (turn 2)")
        send("/models")
        wait("Search models")
        keys("-l", "Gemini other")
        wait("Google Antigravity")
        keys("Enter")
        wait("Select variant")
        wait("medium")
        keys("Enter")
        wait("Select variant", present=False)
        send("Check variant switched")
        wait("ACP variant: gemini-other/medium (turn 3)")
        send("/models")
        wait("Search models")
        keys("-l", "Fixed effort model")
        wait("Google Antigravity")
        keys("Enter")
        wait("Search models", present=False)
        assert "Select variant" not in tm("capture-pane", "-p", "-t", "smoke")
        send("Check variant fixed")
        wait("ACP variant: fixed-effort/fixed (turn 4)")
    elif args.features:
        send("Ask mock")
        wait("The agent has a question.")
        wait("Choose the package manager")
        keys("Enter")
        wait("Other (optional)")
        wait("Type your answer")
        keys("Tab")
        wait("Submit")
        keys("Enter")
        wait("Question was answered")
        wait("Choose a package manager")
        send("/rename Antigravity chat")
        wait("Antigravity chat")
        wait("Choose a package manager", present=False)
        keys("-l", "/rename ")
        wait("/rename")
        keys("Enter")
        wait("Package manager selection discussed")
        send("Dismiss mock choice")
        wait("Choose the test runner")
        keys("Escape")
        wait("Choice was dismissed")
        send("Ask mock choice")
        wait("Choose the test runner")
        keys("Enter")
        wait("Bun was selected")
        send("/agy-work")
        wait("Build hello")
        keys("Escape")
        wait("Antigravity work", present=False)
        keys("-l", "Check attachment @test-attachment")
        wait("test-attachment.txt")
        keys("Enter", "Enter")
        wait("Attachment reached Antigravity")
        send("Begin steer")
        wait("Steering is ready")
        send("Use native steer")
        wait("Native steer reached Antigravity")
        send("Begin queue")
        wait("Queue is ready")
        keys("-l", "Deliver queued turn")
        keys("C-x", "Enter")
        wait("Mock reply: Deliver queued turn")
        wait("3.3K (33%)")
        send("Reply without context telemetry")
        wait("Mock reply: Reply without context telemetry")
        wait("3.3K (33%)")
        wait("(last reported)", present=False)
        send("/variants")
        wait("Select variant")
        keys("Up", "Enter")
        wait("Select variant", present=False)
        send("/compact")
        wait("Native compaction ran at xhigh")
        wait("Recent requests")
        wait("Latest updates")
        wait("1.2K (12%)")
        assert "Earlier messages from this OpenCode conversation." not in tm("capture-pane", "-p", "-t", "smoke")
        send("Check compact continuity")
        wait("Antigravity continued in the compacted conversation")
        send("/compact")
        send("/mock-check-compaction verify")
        wait("Recovery transcript was retained")
        send("/variants")
        wait("Select variant")
        keys("Down", "Enter")
        wait("Select variant", present=False)
        send("/agy-clear")
        keys("Enter")
        wait("Started a fresh Antigravity conversation")
        wait("1.2K (12%)", present=False)
        send("After clear")
        wait("A fresh Antigravity session answered")
        send("/mock-bring-back")
        keys("Enter")
        wait("/mock-bring-back", present=False)
        send("Check side-chat result")
        wait("Antigravity received the side-chat result")
        send("/models")
        wait("Search models")
        keys("-l", "Mock parent model")
        wait("Mock parent model")
        keys("Enter")
        send("Ask the other provider")
        wait("Other provider answered")
        send("/models")
        wait("Search models")
        keys("-l", "Gemini test")
        wait("Google Antigravity")
        keys("Enter")
        wait("Select variant")
        keys("Enter")
        wait("Select variant", present=False)
        send("Check switched history")
        wait("Antigravity received the intervening history")
        send("Launch mock background")
        wait("Native child was launched")
        wait("Antigravity background reply")
        send("/agy-work")
        wait("Mock detached result")
        wait("without session ID")
        keys("-l", "invoke_subagent")
        wait("Mock detached result", present=False)
        keys("Enter")
        wait("Read-only child transcript")
        keys("Escape")
        wait("Antigravity activity", present=False)
        send("Keep this decision")
        wait("Mock reply: Keep this decision")
        wait("3.3K (33%)")
        send("Remove this decision")
        wait("Mock reply: Remove this decision")
        wait("7.2K (36%)")
        send("/undo")
        wait("3.3K (33%)")
        keys("C-c", "C-x", "r")
        wait("7.2K (36%)")
        send("/undo")
        wait("Mock reply: Remove this decision", present=False)
        keys("C-c")
        send("Check the rewind")
        wait("Antigravity resumed with the rewound history")
    elif args.upgrades:
        # 1. Verify startup model-discovery session cleanup ran via agy conversations clean --yes
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline and (not clean_log.exists() or not clean_log.read_text().strip()):
            time.sleep(0.15)
        assert clean_log.exists() and "test" in clean_log.read_text(), f"Expected discovery cleanup log, got {clean_log.read_text() if clean_log.exists() else 'missing'}"
        # 2. Verify additionalDirectories, systemPromptAppend, and session_info_update native title fallback
        send("Check native options")
        wait("Native options verified")
        wait("Native ACP Title")
        # 3. Verify configured mode (accept-edits) and /agy-mode switching to auto
        send("Check mode")
        wait("Active ACP mode: accept-edits")
        send("/agy-mode")
        wait("Antigravity mode")
        keys("-l", "Auto")
        wait("Auto")
        keys("Enter")
        wait("Antigravity mode", present=False)
        send("Check mode")
        wait("Active ACP mode: auto")
        # 4. Verify multi-hunk permission diff preview (both hunks visible)
        send("Approve multi diff")
        wait("alpha-new")
        wait("beta-new")
        keys("Escape")
        wait("Mock edit denied")
        # 5. Verify -32002 session recovery on active RPC
        send("Trigger vanished session")
        wait("Recovered after -32002")
        # 6. Verify live step progress in footer and run_workflow in /agy-work
        send("Run workflow steps")
        wait("Workflow steps active")
        wait("1/2 steps")
        send("/agy-work")
        wait("Run run_workflow")
        keys("Escape")
        wait("Antigravity work", present=False)
        # 7. Verify URL-mode elicitation
        send("Ask url mock")
        wait("Authorize MCP server")
        wait("https://example.invalid/oauth")
        keys("Enter")
        wait("URL elicitation accepted")
        # 8. Verify /agy-usage (agy usage --json)
        send("/agy-usage")
        wait("Gemini Models")
        wait("78%")
        keys("Escape")
        wait("Antigravity usage", present=False)
        # 9. Verify /agy-auth status & SSH login hint
        send("/agy-auth")
        wait("Antigravity authentication")
        keys("Enter")
        wait("agy acp --login")
        keys("Escape")
        wait("Antigravity auth", present=False)
        # 10. Verify /agy-cmd advertised Antigravity command forwarding
        send("/agy-cmd")
        wait("Antigravity commands & skills")
        keys("-l", "boost")
        wait("/boost")
        keys("Enter")
        wait("Optional arguments")
        keys("-l", "check everything")
        keys("Enter")
        wait("Boost command ran: /boost check everything")
        # 11. Verify native ACP session/fork on a full-session tip fork
        send("/fork")
        wait("Full session")
        keys("Enter")
        wait("Forked session")
        send("Native fork prompt")
        wait("Native ACP fork succeeded")
        # 12. Verify /agy-attach (session/list + session/resume)
        send("/agy-attach")
        wait("Old chat")
        keys("Enter")
        wait("Attach Antigravity conversation", present=False)
        send("Check attached session")
        wait("Attached session 'old' answered")
    elif args.fork:
        send("Fork source first")
        wait("Mock reply: Fork source first")
        send("Fork source later")
        wait("Mock reply: Fork source later")
        send("/fork")
        wait("Full session")
        keys("Down", "Enter")
        wait("Forked session")
        wait("Mock reply: Fork source later", present=False)
        keys("C-c")
        send("Fork first message")
        wait("Fork received the earlier turn")
        send("Fork second message")
        wait("Fork continued without resending history")
    elif not args.real_catalog and not args.subagent:
        send("Hello native")
        wait("Mock reply: Hello native")
        if not args.full_access:
            send("Check activity summary")
            wait("Activity summary fixture complete")
            summary = "1 command, 3 edits, 1 thought, 2 reads, 3 tools"
            screen = wait(summary)
            row, line = next((i, line) for i, line in enumerate(screen.splitlines(), 1) if summary in line)
            column = line.index(summary) + 2
            # Expand the native activity summary, then check the diff gutter and both versions.
            keys("-l", f"\x1b[<0;{column};{row}M\x1b[<0;{column};{row}m")
            wait("- before")
            wait("+ after")
        send("Approve mock")
        if args.full_access:
            wait("Mock edit approved without prompting")
            keys("BTab")
            wait("Plan")
            send("Check plan")
            wait("Plan resumed in sandbox")
        else:
            wait("Edit mock.txt")
            keys("Escape")
            wait("Mock edit denied")
            paste("Pasted first line\nPasted second line\nPasted third line")
            wait("[Pasted ~3 lines]")
            keys("Enter")
            wait("All pasted lines reached Antigravity")
            image = project / "paste-fixture.png"
            image.write_bytes(base64.b64decode(
                "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
            ))
            paste(str(image))
            wait("[Image 1]")
            keys("Enter")
            wait("Pasted image reached Antigravity")
            send("/models")
            wait("Search models")
            keys("-l", "Third-party model")
            wait("Google Antigravity")
            keys("Enter")
            wait("Select variant")
            wait("extra")
            keys("Down", "Enter")
            wait("Select variant", present=False)
            send("Check model")
            wait("Third-party model selected")
    print("Native TUI " + ("real catalog OK (no prompt sent)" if args.real_catalog else "mock smoke passed"))
finally:
    subprocess.run([*tmux, "kill-server"], capture_output=True, check=False)
    workspace.cleanup()
