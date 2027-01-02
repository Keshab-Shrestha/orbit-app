"""Manage the local macOS build. Commands: reconcile, integrate TOKEN, source, stamp, verify, install, status, rollback."""
from contextlib import closing
import ctypes
import fcntl
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import secrets
import shutil
import signal
import stat
import sqlite3
import subprocess
import sys
import tempfile
import time
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
HOME = Path.home() / ".orbit"
APP = Path("/Applications/Orbit.app")
DEBUG = ROOT / "core/target/debug/bundle/macos/Orbit.app"
RELEASE = ROOT / "core/target/release/bundle/macos/Orbit.app"
RECOVERY = APP.parent / ".Orbit-local-recovery"
PREVIOUS = RECOVERY / "Previous.app"
RECEIPT = RECOVERY / "versions.json"
META = "Contents/Resources/sidecar/dist/client/orbit-build.json"


class Busy(RuntimeError):
    """Orbit has running work. Nothing was changed, so the same build can be installed later."""


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def git(cwd, *args):
    return subprocess.check_output(["git", "--no-optional-locks", "-c", "core.fsmonitor=false", *args],
                                   cwd=cwd, timeout=45)


def names(cwd, *args):
    return set(filter(None, git(cwd, *args).split(b"\0")))


def fingerprint(root, raw):
    path = root / os.fsdecode(raw)
    # A path deleted in another checkout might now be under a symlink here.
    require(path.parent.resolve().is_relative_to(root), "Changed path escapes its checkout")
    try:
        info = path.lstat()
    except (FileNotFoundError, NotADirectoryError):
        return "absent"
    if stat.S_ISLNK(info.st_mode):
        return "link:" + hashlib.sha256(os.fsencode(os.readlink(path))).hexdigest()
    if stat.S_ISDIR(info.st_mode):
        require((path / ".git").exists(), "Cannot reconcile a directory replacing a file")
        require(not git(path, "status", "--porcelain"), "Uncommitted submodule changes")
        return "submodule:" + git(path, "rev-parse", "HEAD").decode().strip()
    require(stat.S_ISREG(info.st_mode), "Unexpected file type in checkout")
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return ("exec:" if info.st_mode & 0o111 else "file:") + digest.hexdigest()


def file_set(root, paths):
    digest = hashlib.sha256()
    for raw in sorted(paths):
        digest.update(raw + b"\0" + fingerprint(root, raw).encode() + b"\0")
    return digest.hexdigest()


def edits(root, base):
    return names(root, "diff", "--no-ext-diff", "--no-renames", "--name-only", "-z", base, "--") | \
        names(root, "ls-files", "--others", "--exclude-standard", "-z")


def worktrees():
    for block in git(ROOT, "worktree", "list", "--porcelain", "-z").split(b"\0\0"):
        if not block:
            continue
        fields = dict((key, value) for row in block.split(b"\0")
                      for key, _, value in [row.partition(b" ")])
        if b"bare" in fields:
            continue
        path = Path(os.fsdecode(fields[b"worktree"])).resolve()
        require(path.is_dir() and (path / ".git").exists(),
                f"Linked checkout unavailable: {path}. Restore it or review git worktree list.")
        require(not git(path, "ls-files", "-u", "-z"), f"Unresolved Git conflicts in {path}")
        yield path, fields[b"HEAD"].decode()


def active_writers(roots):
    path = HOME / "userdata/checkout-ownership.sqlite"
    if not path.exists():
        return []
    with closing(database("userdata/checkout-ownership.sqlite")) as db:
        rows = db.execute("SELECT root,pid,run FROM writers").fetchall()
    active = []
    for folder, pid, run in rows:
        owned = Path(folder).resolve()
        if any(owned.is_relative_to(r) or r.is_relative_to(owned) for r in roots):
            try:
                os.kill(pid, 0)
            except ProcessLookupError:
                continue
            active.append(run)
    return active


def reconciliation():
    trees = dict(worktrees())
    require(ROOT in trees, "Release must run from a registered checkout")
    head = trees[ROOT]
    base_changes = edits(ROOT, head)
    report = dict(commit=head, dirty=len(base_changes), contributors=[], pending=[], conflicts=[],
                  active=active_writers(trees))
    required = []
    for ref in filter(None, os.environ.get("ORBIT_REQUIRE_REFS", "").split(",")):
        commit = git(ROOT, "rev-parse", "--verify", "--end-of-options", ref + "^{commit}").decode().strip()
        require(git(ROOT, "merge-base", head, commit).decode().strip() == commit,
                "Required revision is missing from release history: " + ref)
        required.append(commit)
    report["required"] = sorted(set(required))
    deferred = set(filter(None, os.environ.get("ORBIT_DEFER_WORKTREES", "").split(",")))
    proposed = {}
    for path, tip in trees.items():
        if path == ROOT:
            continue
        base = git(ROOT, "merge-base", head, tip).decode().strip()
        theirs = edits(path, base)
        ours = edits(ROOT, base)
        label = str(path)
        token = hashlib.sha256((label + "\0" + head + tip + file_set(path, theirs)).encode()).hexdigest()
        skip = token in deferred
        if skip:
            deferred.remove(token)
        matched = 0
        for name in sorted(theirs):
            if fingerprint(path, name) == fingerprint(ROOT, name):
                matched += 1
            elif not skip:
                proposed.setdefault(name, []).append((label, fingerprint(path, name), name in ours))
        report["contributors"].append(dict(worktree=label, commit=tip, token=token, changes=len(theirs),
                                           matched=matched, deferred=skip))
    for name, entries in proposed.items():
        differs = len({signature for _, signature, _ in entries}) > 1
        for label, _, overlap in entries:
            kind = "conflicts" if overlap or differs else "pending"
            report[kind].append(dict(worktree=label, path=os.fsdecode(name)))
    require(not deferred, "Deferred checkout changed. Review its contributions again.")
    return report


def integrate(token):
    """Apply one reviewed set of non-overlapping changes without staging or switching branches."""
    require(re.fullmatch("[a-f0-9]{64}", token), "Select one token from the reconciliation report.")
    report = reconciliation()
    require(not report["active"], "Wait for active Orbit turns before integrating.")
    selected = next((c for c in report["contributors"] if c["token"] == token), None)
    require(selected and not selected["deferred"], "Source changed or excluded. Reconcile again.")
    root = Path(selected["worktree"])
    require(not any(row["worktree"] == str(root) for row in report["conflicts"]),
            "Both checkouts changed the same file. Review the conflict manually.")
    pending = {row["path"] for row in report["pending"] if row["worktree"] == str(root)}
    require(pending, "No missing changes in this checkout.")
    base = git(ROOT, "merge-base", report["commit"], selected["commit"]).decode().strip()
    before = file_set(ROOT, names(ROOT, "ls-files", "-z", "--cached", "--others", "--exclude-standard"))
    untracked = names(root, "ls-files", "--others", "--exclude-standard", "-z")
    prefixes = ["--src-prefix=a/", "--dst-prefix=b/"]
    patch = bytearray()
    for name in sorted(pending):
        raw = os.fsencode(name)
        source = fingerprint(root, raw)
        require(not source.startswith(("submodule:", "link:")), "Review symlinks and submodules manually.")
        if raw in untracked:
            require(fingerprint(ROOT, raw) == "absent", "An untracked file would replace local work.")
            diff = subprocess.run(["git", "diff", *prefixes, "--no-ext-diff", "--no-textconv", "--binary",
                                   "--no-index", "--", "/dev/null", name], cwd=root, stdout=subprocess.PIPE)
            require(diff.returncode == 1, "Unable to prepare new file.")
            patch.extend(diff.stdout)
        else:
            patch.extend(git(root, "--literal-pathspecs", "diff", *prefixes, "--no-ext-diff", "--no-textconv",
                             "--no-renames", "--binary", base, "--", name))
    require(patch, "Empty integration patch. Review the selected checkout.")
    args = ["git", "apply", "--whitespace=nowarn"]
    subprocess.run([*args, "--check"], cwd=ROOT, input=bytes(patch), check=True)
    require(reconciliation() == report and
            file_set(ROOT, names(ROOT, "ls-files", "-z", "--cached", "--others", "--exclude-standard")) == before,
            "Work changed during reconciliation. Review the fresh report.")
    subprocess.run(args, cwd=ROOT, input=bytes(patch), check=True)
    require(all(fingerprint(root, os.fsencode(n)) == fingerprint(ROOT, os.fsencode(n)) for n in pending),
            "Integrated edits differ from the selected checkout. Inspect git diff before continuing.")
    print("Applied", len(pending), "paths. Review git diff and git status before committing.")


def manifest():
    report = reconciliation()
    require(not report["active"], "An Orbit turn owns this checkout. Finish it before releasing.")
    if report["conflicts"] or report["pending"]:
        raise RuntimeError(f"{len(report['conflicts'])} conflicting and {len(report['pending'])} missing "
                           "contributions. Run python3 scripts/orbit-release.py reconcile before building.")
    paths = names(ROOT, "ls-files", "-z", "--cached", "--others", "--exclude-standard")
    source = file_set(ROOT, paths)
    contributors = sorted((r["token"], r["deferred"]) for r in report["contributors"])
    integration = dict(commit=report["commit"], files=len(paths), dirty=report["dirty"],
                       required=report["required"], worktrees=contributors)
    require(git(ROOT, "rev-parse", "HEAD").decode().strip() == report["commit"], "Checkout changed during scan")
    return dict(source=hashlib.sha256(source.encode() + json.dumps(integration, sort_keys=True).encode()).hexdigest(),
                integration=integration)


def source_id():
    return manifest()["source"]


def verify_release(record):
    require(record.get("source") == source_id(),
            "Build inputs or intended contributions changed. Reconcile and rebuild before installing.")


def stamp(bundle, expected):
    inputs = manifest()
    require(inputs["source"] == expected, "Source changed during the build. Rebuild before installing.")
    migrations = ROOT / "sidecar/src/persistence/Migrations"
    digest = hashlib.sha256()
    for path in sorted(migrations.rglob("*.ts")):
        digest.update(str(path.relative_to(migrations)).encode() + hashlib.sha256(path.read_bytes()).digest())
    record = dict(**inputs, revision=os.environ["VITE_ORBIT_REVISION"],
                  built=os.environ["VITE_ORBIT_BUILD_DATE"], migrations=digest.hexdigest())
    (bundle / META).write_text(json.dumps(record) + "\n")


def inspect(bundle):
    require(bundle.is_dir() and not bundle.is_symlink(), f"Not a local bundle: {bundle}")
    info = plistlib.loads((bundle / "Contents/Info.plist").read_bytes())
    require(info.get("CFBundleIdentifier") == "dev.orbit.app" and info.get("CFBundleExecutable") == "orbit",
            "Unexpected app identity")
    subprocess.run(["codesign", "--verify", "--deep", "--strict", bundle], check=True)
    binary = bundle / "Contents/MacOS/orbit"
    headers = subprocess.check_output(["otool", "-l", binary], text=True)
    section = re.search(r"sectname __orbit_abi\s+segname __TEXT\s+addr \S+\s+size 0x0*40\s+offset (\d+)", headers)
    require(section, "Missing storage compatibility marker")
    with binary.open("rb") as stream:
        stream.seek(int(section[1]))
        abi = stream.read(64).decode("ascii")
    require(re.fullmatch("[a-f0-9]{64}", abi), "Invalid storage marker")
    meta = bundle / META
    record = json.loads(meta.read_text()) if meta.is_file() else {"revision": "Pre-versioned Orbit"}
    seal = hashlib.sha256((bundle / "Contents/_CodeSignature/CodeResources").read_bytes())
    seal.update(hashlib.sha256(binary.read_bytes()).digest())
    return dict(record, seal=seal.hexdigest(), abi=abi)


def live():
    rows = subprocess.check_output(["ps", "-axo", "pid=,comm="], text=True).splitlines()
    result = []
    for row in rows:
        if row.endswith("/Orbit.app/Contents/MacOS/orbit"):
            pid, binary = row.split(None, 1)
            result.append((int(pid), Path(binary).parents[2]))
    return result


def database(name):
    return sqlite3.connect((HOME / name).as_uri() + "?mode=ro", uri=True, timeout=8)


def idle():
    with closing(database("userdata/statev2.sqlite")) as db, closing(database("orbit.sqlite")) as tasks:
        running = db.execute("""SELECT count(*) FROM orchestration_v2_projection_runs
            WHERE completed_at IS NULL AND status NOT IN ('completed','cancelled','failed','interrupted')
            AND NOT (status='queued' AND json_extract(payload_json,'$.queueHeld') IS 1)""").fetchone()[0]
        children = db.execute("""SELECT count(*) FROM orchestration_v2_projection_subagents
            WHERE status IN ('pending','waiting','running')""").fetchone()[0]
        jobs = tasks.execute("SELECT count(*) FROM automation_runs WHERE duration_ms IS NULL").fetchone()[0]
        if running or children or jobs:
            raise Busy("Orbit has work in progress. The app was left running.")


def backup():
    folder = HOME / "backups"
    folder.mkdir(mode=0o700, exist_ok=True)
    path = Path(tempfile.mkdtemp(prefix="before-release-", dir=folder))
    for name in ["orbit.sqlite", "userdata/statev2.sqlite"]:
        with closing(database(name)) as db, closing(sqlite3.connect(path / Path(name).name)) as dest:
            db.backup(dest)
            require(dest.execute("PRAGMA quick_check").fetchall() == [("ok",)],
                    f"Backup failed integrity checks for {name}. Orbit was left untouched.")
    if (HOME / "agents").exists():
        shutil.copytree(HOME / "agents", path / "agents", symlinks=True)
    return str(path)


def exchange(a, b):
    rename = ctypes.CDLL(None, use_errno=True).renamex_np
    if rename(os.fsencode(a), os.fsencode(b), 2):
        raise OSError(ctypes.get_errno(), "Atomic switch failed")


def save(state):
    with tempfile.NamedTemporaryFile("w", dir=RECOVERY, delete=False) as stream:
        json.dump(state, stream, indent=2)
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(stream.name, RECEIPT)


def stop(process):
    require(live() == [process], "Another Orbit instance appeared")
    idle()
    os.kill(process[0], signal.SIGTERM)
    for _ in range(120):
        if not live():
            return
        time.sleep(0.25)
    raise RuntimeError("Orbit is still shutting down. No forced termination.")


def start(app):
    trial = secrets.token_hex(16)
    marker = HOME / ("install-ready-" + trial)
    subprocess.run(["open", "-n", "--env", "ORBIT_INSTALL_TRIAL=" + trial, app], check=True)
    for _ in range(75):
        time.sleep(1)
        running = live()
        if not running or running[0][1] != app or not marker.exists():
            continue
        try:
            port = int((HOME / "launcher/proxy-port").read_text())
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/orbit/api/health", timeout=2) as response:
                if json.load(response)["store"] == "ready":
                    marker.unlink()
                    print("Orbit ready", app, running[0][0], flush=True)
                    return
        except (OSError, ValueError, KeyError):
            pass
    raise RuntimeError("Orbit did not confirm both its main window and database")


def switch(rollback):
    current = live()
    require(len(current) <= 1, "Multiple Orbit windows are running in separate processes")
    original = current[0][1] if current else APP if APP.exists() else DEBUG
    require(original in (DEBUG, RELEASE, APP), "Quit the other installation first")
    require(not APP.exists() or original == APP, "A different Orbit is already installed")
    candidate = PREVIOUS if rollback else RELEASE
    before, after = inspect(original), inspect(candidate)
    prior = json.loads(RECEIPT.read_text()) if RECEIPT.exists() else {}
    if rollback:
        require(prior.get("previous") == after and prior.get("current") == before, "Rollback receipt mismatch")
    else:
        verify_release(after)
    require(storage_compatible(before, after), "Storage format changed. Review migration first.")
    if "migrations" in before and "migrations" in after:
        require(before["migrations"] == after["migrations"], "Sidecar migrations changed. Review first.")
    idle()
    if before["seal"] == after["seal"] and original == APP:
        if current:
            stop(current[0])
        start(APP)
        require(inspect(APP) == after, "Installed release changed during launch")
        return
    stage = Path(tempfile.mkdtemp(prefix="release-", dir=RECOVERY))
    try:
        pending = stage / "Orbit.app"
        subprocess.run(["ditto", candidate, pending], check=True)
        require(inspect(pending) == after, "Release changed while staging")
        initial = not APP.exists()
        old = stage / "Baseline.app" if initial else pending
        if initial:
            subprocess.run(["ditto", original, old], check=True)
            require(inspect(old) == before, "Previous build changed")
        snapshot = backup()
        require(live() == current and inspect(original) == before, "Running version changed")
        if not rollback:
            verify_release(after)
        idle()
        if current:
            stop(current[0])
    except Exception:
        shutil.rmtree(stage, ignore_errors=True)
        raise
    switched = False
    try:
        require(not live(), "Orbit has already reopened")
        if initial:
            pending.rename(APP)
        else:
            exchange(APP, pending)
        switched = True
        require(inspect(APP) == after, "Installed app does not match the verified staged build")
        start(APP)
        require(inspect(APP) == after, "Installed build changed during startup")
    except Exception as error:
        if switched:
            processes = live()
            if processes:
                require(len(processes) == 1 and processes[0][1] == APP, "Rollback deferred while another app is open")
                try:
                    stop(processes[0])
                except Busy as busy:
                    raise RuntimeError("The new version did not start correctly, and it has running work. Quit Orbit, then run the rollback command.") from busy
            if initial:
                APP.rename(pending)
            else:
                exchange(APP, pending)
        if not live():
            start(original)
        if switched:
            raise RuntimeError("The new version did not start correctly. The earlier version is back.") from error
        raise
    if PREVIOUS.exists():
        exchange(old, PREVIOUS)
    else:
        old.rename(PREVIOUS)
    save(dict(current=after, previous=before, backup=snapshot, installed=int(time.time()),
              checkout=str(ROOT), changes=changes(before.get("integration",{}).get("commit"),after.get("integration",{}).get("commit"))))
    shutil.rmtree(stage)
    progress("installed", "Installed and verified.")
    after_install(after, rollback)
    print("Installed", after["revision"], "· rollback", before["revision"], flush=True)


DOCK_HELPER = r"""import AppKit
import Foundation
let domain = "com.apple.dock" as CFString
let key = "persistent-apps" as CFString
let id = "dev.orbit.app"
let app = URL(fileURLWithPath:"/Applications/Orbit.app",isDirectory:true)
func read()->[[String:Any]]{
    CFPreferencesAppSynchronize(domain)
    return CFPreferencesCopyAppValue(key,domain) as? [[String:Any]] ?? []
}
let original=read()
let indexes=original.indices.filter { i in
    guard let data=original[i]["tile-data"] as? [String:Any],
          let file=data["file-data"] as? [String:Any], let link=file["_CFURLString"] as? String,
          let url=URL(string:link),url.isFileURL,url.lastPathComponent=="Orbit.app"
    else {return false}
    return data["bundle-identifier"] as? String==id && (url.path==app.path || url.path.contains("/target/") || !FileManager.default.fileExists(atPath:url.path))
}
guard Bundle(url:app)?.bundleIdentifier==id, let first=indexes.first, var data=original[first]["tile-data"] as? [String:Any] else {exit(0)}
var stale=false
if indexes.count==1, let book=data["book"] as? Data, let resolved=try? URL(resolvingBookmarkData:book,options:[.withoutUI,.withoutMounting],relativeTo:nil,bookmarkDataIsStale:&stale),!stale,resolved.path==app.path,
    (data["file-data"] as? [String:Any])?["_CFURLString"] as? String == app.absoluteString {exit(0)}
let bookmark=try app.bookmarkData(options:[],includingResourceValuesForKeys:nil,relativeTo:nil)
let resolved=try URL(resolvingBookmarkData:bookmark,options:[.withoutUI,.withoutMounting],relativeTo:nil,bookmarkDataIsStale:&stale)
guard resolved.path==app.path,!stale else {exit(2)}
data["file-data"]=["_CFURLString":app.absoluteString,"_CFURLStringType":15]
data["book"]=bookmark
var next=original
next[first]["tile-data"]=data
for index in indexes.dropFirst().reversed(){ next.remove(at:index) }
guard (original as NSArray).isEqual(read() as NSArray) else {exit(3)}
CFPreferencesSetAppValue(key,next as CFArray,domain)
guard CFPreferencesAppSynchronize(domain) else { exit(4) }
print("updated")
"""


def cleanup_builds():
    flag = HOME / "build-cleanup"
    if not flag.is_file() or flag.is_symlink() or flag.read_text() != "on":
        return
    if ROOT.is_relative_to("/Volumes") or not PREVIOUS.is_dir() or PREVIOUS.is_symlink():
        return
    if len(live()) != 1 or live()[0][1] != APP:
        return
    for path in (ROOT / "core/target/swift-orbit-keys", ROOT / "core/target/swift-orbit-screen", DEBUG):
        if not path.is_dir() or path.resolve() != path or path.stat().st_dev != ROOT.stat().st_dev:
            continue
        if git(ROOT, "ls-files", "--", str(path)) or not git(ROOT, "check-ignore", "--", str(path)):
            continue
        if path == DEBUG:
            inspect(path)
        elif not (path / "build.db").is_file():
            continue
        shutil.rmtree(path)
        print("Removed local build output", path)


def after_install(record, rollback):
    try:
        result = subprocess.run(["/usr/bin/swift", "-"], input=DOCK_HELPER, text=True,
                                capture_output=True, check=True, timeout=45)
        if "updated" in result.stdout:
            subprocess.run(["/usr/bin/killall", "-u", subprocess.check_output(["/usr/bin/id","-un"], text=True).strip(), "Dock"])
            print("Refreshed the existing Orbit shortcut")
    except (OSError, subprocess.SubprocessError):
        print("Check the Orbit Dock shortcut manually", file=sys.stderr)
    if rollback:
        return
    try:
        with (ROOT / ".orbit-build-cache/app.lock").open("a") as handle:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            if RELEASE.resolve() != RELEASE or not RELEASE.is_dir() or live()[0][1] != APP:
                return
            if inspect(RELEASE) == record and inspect(APP) == record and not git(ROOT,"ls-files","--",str(RELEASE)):
                shutil.rmtree(RELEASE)
                print("Removed verified staging copy")
                cleanup_builds()
    except (OSError, subprocess.SubprocessError, RuntimeError, IndexError):
        print("Some local build outputs may need manual review", file=sys.stderr)


PROGRESS = RECOVERY / "update.json"


def progress(phase, note, **extra):
    with tempfile.NamedTemporaryFile("w", dir=RECOVERY, delete=False) as stream:
        json.dump(dict(phase=phase, note=note, pid=os.getpid(), at=int(time.time()), **extra), stream)
    os.replace(stream.name, PROGRESS)


def storage_compatible(a, b):
    if a["abi"] == b["abi"]:
        return True
    # 3676b8d7 guarded the backup chmod with cfg(unix). Both Mac builds use
    # mode 0600 and identical SQL. Recognize this pair in either direction.
    return bool(a.get("migrations")) and a["migrations"] == b.get("migrations") and {
        a["abi"], b["abi"]
    } == {
        "58c699be5848b6020da3b1c1279ed6039a02a4ebe4ed0f42995ff8f6896cf5ec",
        "65f91b9d10e13bfb453280f13acdb7c172a17e82b3720ae77f887a44f7fc9636",
    }


def compatible(a, b):
    return storage_compatible(a, b) and a.get("migrations") == b.get("migrations")


def changes(base, head):
    if not all(re.fullmatch("[0-9a-f]{40}", rev or "") for rev in [base,head]):
        return []
    try:
        return git(ROOT,"log","--no-show-signature","--no-decorate","-12","--format=%s",base+".."+head).decode(errors="replace").splitlines()
    except subprocess.SubprocessError:
        return []


def overview():
    receipt=json.loads(RECEIPT.read_text())
    current=receipt["current"]
    head=git(ROOT,"rev-parse","--verify","HEAD").decode().strip()
    state=json.loads(PROGRESS.read_text()) if PROGRESS.is_file() else {}
    if state.get("phase") in ("building","preview","installing"):
        try:
            os.kill(state["pid"],0)
        except ProcessLookupError:
            state=dict(phase="interrupted",note="Update interrupted. Check the build log.")
    previous=receipt.get("previous",{})
    notes=changes(current["integration"]["commit"],head)
    out=dict(head=head, state=state, current=current["integration"]["commit"]==head, busy=False,
             dirty=len(git(ROOT,"status","--porcelain").splitlines()), changes=notes, installed=receipt.get("changes",[]),
             rollback=previous.get("revision") if PREVIOUS.is_dir() else None)
    # This report is read often, so it does not check signatures. Preview and apply verify the build before they use it.
    if RELEASE.is_dir() and state.get("phase")=="ready":
        try:
            candidate=json.loads((RELEASE / META).read_text())
            if candidate["integration"]["commit"]==head and candidate["integration"]["dirty"]==0 and not out["dirty"]:
                out.update(candidate=candidate["revision"], compatible=bool(state.get("compatible")))
            else:
                out.update(problem="The source changed after this build. Rebuild first.")
        except (OSError, ValueError, KeyError):
            out.update(problem="The finished build is not readable. Rebuild first.")
    try:
        idle()
    except (Busy, sqlite3.Error):
        out.update(busy=True)
    print(json.dumps(out))


def preview(candidate):
    require(candidate["integration"]["dirty"]==0,"Commit changes before previewing.")
    with tempfile.TemporaryDirectory(prefix="orbit-preview-", dir="/private/tmp") as temp:
        home=Path(temp)
        app=home/"Orbit Preview.app"
        subprocess.run(["ditto", RELEASE, app], check=True)
        require(inspect(app)==candidate,"Preview changed while copying")
        info=app/"Contents/Info.plist"
        meta=plistlib.loads(info.read_bytes())
        meta.update(CFBundleIdentifier="dev.orbit.preview", CFBundleName="Orbit Preview",CFBundleDisplayName="Orbit Preview")
        info.write_bytes(plistlib.dumps(meta))
        subprocess.run(["codesign","--force","--sign","-","--identifier","dev.orbit.preview",app],check=True)
        subprocess.run(["codesign","--verify","--deep","--strict",app],check=True)
        env=dict(HOME=temp, CFFIXED_USER_HOME=temp, TMPDIR=temp, ORBIT_HOME=str(home/"profile"),
                 PATH="/usr/bin:/bin:/usr/sbin:/sbin", ORBIT_RELEASE_PREVIEW="1",
                 ORBIT_TELEMETRY_ENABLED="false", LANG="en_US.UTF-8")
        progress("preview","Disposable profile open. Quit Orbit Preview to finish.")
        subprocess.run([app/"Contents/MacOS/orbit"], cwd=home, env=env, check=True)
    progress("ready","Preview closed. Disposable profile removed.",compatible=compatible(inspect(APP),candidate))


def manage(action, expected):
    require(git(ROOT,"rev-parse","HEAD").decode().strip()==expected, "Checkout changed. Refresh first.")
    current=inspect(APP)
    require(current==json.loads(RECEIPT.read_text())["current"], "Installed build changed.")
    if action=="prepare":
        require(manifest()["integration"]["dirty"]==0,"Commit your changes before preparing an update.")
        progress("building","Building the reviewed local revision in the background.")
        env=dict(os.environ,ORBIT_RELEASE="1", ORBIT_SKIP_TESTS="1", ORBIT_SKIP_INSTALL="1", ORBIT_BUNDLER="bun")
        subprocess.run(["/bin/sh","scripts/build-app.sh"],cwd=ROOT,check=True,env=env)
    candidate=inspect(RELEASE)
    verify_release(candidate)
    require(candidate["integration"]["commit"]==expected and candidate["integration"]["dirty"]==0,"Revision changed. Prepare again.")
    if action=="preview":
        preview(candidate)
    elif action=="apply":
        require(compatible(current,candidate),"Storage versions differ. Review the migration.")
        idle()
        progress("installing","Installing verified build.")
        switch(False)
        progress("installed","Installed and verified.")
    else:
        fits=compatible(current,candidate)
        progress("ready","The new version is ready." if fits else "Preview only. Storage versions differ.",compatible=fits)


if __name__ == "__main__":
    command = sys.argv[1]
    if command=="overview":
        overview()
    elif command in ("prepare","preview","apply"):
        with (RECOVERY/"lock").open("a") as lock:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
            try:
                progress({"prepare":"building","preview":"preview","apply":"installing"}[command],"Checking checkout and signatures…")
                manage(command,sys.argv[2])
            except Busy as error:
                # Only an install checks for running work, and it does so before it changes the app.
                progress("ready",str(error),compatible=True)
                raise
            except Exception as error:
                progress("failed",str(error)[:240] if isinstance(error,RuntimeError) else "Release failed. See update.log in the recovery folder.")
                raise
    elif command == "integrate":
        require(len(sys.argv) == 3, "Expected integrate TOKEN from reconcile.")
        integrate(sys.argv[2])
    elif command == "reconcile":
        report = reconciliation()
        print(json.dumps(report, indent=2))
        if report["pending"] or report["conflicts"] or report["active"]:
            sys.exit("Contributions need review. No files were changed.")
    elif command == "verify":
        candidate = Path(sys.argv[2]) if len(sys.argv) > 2 else APP
        installed = inspect(candidate)
        verify_release(installed)
        if candidate == APP:
            require(json.loads(RECEIPT.read_text())["current"] == installed, "Installed receipt mismatch")
        print("Verified", installed["revision"], "·", installed["integration"]["files"], "files")
    elif command == "source":
        print(source_id())
    elif command == "stamp":
        stamp(Path(sys.argv[2]), sys.argv[3])
    elif command == "status":
        print(RECEIPT.read_text() if RECEIPT.exists() else "No managed installation")
    elif command in ("install", "rollback"):
        RECOVERY.mkdir(mode=0o700, exist_ok=True)
        info = RECOVERY.lstat()
        require(not RECOVERY.is_symlink() and info.st_uid == os.getuid() and not info.st_mode & 0o077,
                "Expected a private release directory")
        with (RECOVERY / "lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            switch(command == "rollback")
    else:
        sys.exit("Expected reconcile, integrate TOKEN, source, stamp, verify, install, rollback or status")
