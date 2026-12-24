"""Open a wiki sync PR when a validated merge to EERP ``dev`` is technical.

Pure helpers (checkpoint rewrite, already-synced check, PR body) are
unit-tested locally. ``main()`` drives ``gh`` and ``git`` and therefore
only runs in the workflow, where ``DOCS_WIKI_TOKEN`` is available; any
subprocess failure raises ``SystemExit`` loudly instead of reporting a
silent success.
"""

import argparse
import base64
import json
import os
import re
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

# This script is executed from the repository root by the workflow
# (``python3 tools/docs-pipeline/sync.py ...``), so its directory is not
# on ``sys.path``. Insert it explicitly before importing the sibling
# ``classify`` module, regardless of the caller's working directory.
sys.path.insert(0, str(Path(__file__).resolve().parent))

from classify import is_technical  # noqa: E402

DEFAULT_REPO = "noiia/EERP-Documentation-Wiki"
CHECKPOINT_PATH = ".docs-sync.json"
SHORT_LENGTH = 7


def build_checkpoint(previous: dict, *, commit: str, date: str, subject: str, synced_at: str) -> dict:
    """Return a copy of ``previous`` with only the sync fields updated."""
    checkpoint = dict(previous)
    checkpoint["eerp_dev_commit"] = commit
    checkpoint["eerp_dev_commit_short"] = commit[:SHORT_LENGTH]
    checkpoint["eerp_dev_commit_date"] = date
    checkpoint["eerp_dev_commit_subject"] = subject
    checkpoint["synced_at"] = synced_at
    return checkpoint


def is_already_synced(previous: dict, head_sha: str) -> bool:
    return previous.get("eerp_dev_commit") == head_sha


def render_pr_body(previous_sha: str, head_sha: str, changed: list[str]) -> str:
    """Render the sync PR body: the diff range, changed files, and instruction."""
    short = head_sha[:SHORT_LENGTH]
    if previous_sha:
        range_line = f"EERP `dev` `{previous_sha}..{short}`"
    else:
        range_line = f"EERP `dev` `{short}`"
    lines = [
        f"Synchronize the wiki with {range_line}.",
        "",
        "Changed files since the previous checkpoint:",
        "",
    ]
    if changed:
        lines.extend(f"- `{path}`" for path in changed)
    else:
        lines.append("- (none)")
    lines.extend(
        [
            "",
            "Update affected pages to reflect these changes before merging.",
            "Merging this pull request publishes the updated documentation site.",
            "",
        ]
    )
    return "\n".join(lines)


def _redact(text: str) -> str:
    """Mask embedded ``x-access-token`` credentials in error messages."""
    return re.sub(r"(x-access-token:)[^@\s]+", r"\1***", text)


def _run(argv: list[str], **kwargs) -> subprocess.CompletedProcess:
    result = subprocess.run(argv, capture_output=True, text=True, **kwargs)
    if result.returncode != 0:
        stderr = result.stderr.strip()
        detail = f"\n{_redact(stderr)}" if stderr else ""
        raise SystemExit(f"command failed: {_redact(' '.join(argv))}{detail}")
    return result


def _read_changed_files(path: str) -> list[str]:
    text = sys.stdin.read() if path == "-" else Path(path).read_text(encoding="utf-8")
    return [line.strip() for line in text.splitlines() if line.strip()]


def _fetch_checkpoint(repo: str, env: dict) -> dict:
    result = _run(["gh", "api", f"repos/{repo}/contents/{CHECKPOINT_PATH}"], env=env)
    try:
        payload = json.loads(result.stdout)
        decoded = base64.b64decode(payload["content"]).decode("utf-8")
        checkpoint = json.loads(decoded)
    except (KeyError, TypeError, ValueError) as exc:
        raise SystemExit(f"failed to parse current {CHECKPOINT_PATH} from {repo}: {exc}") from exc
    if not isinstance(checkpoint, dict):
        raise SystemExit(f"current {CHECKPOINT_PATH} from {repo} is not a JSON object")
    return checkpoint


def _has_open_pr(repo: str, branch: str, env: dict) -> bool:
    result = _run(
        [
            "gh",
            "pr",
            "list",
            "--repo",
            repo,
            "--head",
            branch,
            "--state",
            "open",
            "--json",
            "number,url",
        ],
        env=env,
    )
    try:
        prs = json.loads(result.stdout)
    except ValueError as exc:
        raise SystemExit(f"failed to parse open PR list for {branch} in {repo}: {exc}") from exc
    if not isinstance(prs, list):
        raise SystemExit(f"unexpected open PR list response for {branch} in {repo}")
    return bool(prs)


def _remote_branch_exists(clone_dir: str, branch: str, env: dict) -> bool:
    """Return True if ``origin`` already has ``branch`` (empty output = absent)."""
    result = _run(["git", "ls-remote", "--heads", "origin", branch], cwd=clone_dir, env=env)
    return bool(result.stdout.strip())


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", default=DEFAULT_REPO)
    parser.add_argument("--head-sha", required=True)
    parser.add_argument("--head-date", required=True)
    parser.add_argument("--head-subject", required=True)
    parser.add_argument("--changed-files", required=True, help="Newline-separated file, or '-' for stdin")
    parser.add_argument("--base-sha", default="", help="Previous checkpoint commit, used only in the PR body")
    parser.add_argument("--token", default=os.environ.get("DOCS_WIKI_TOKEN"), help="Defaults to DOCS_WIKI_TOKEN")
    args = parser.parse_args(argv)

    if not args.token:
        raise SystemExit("DOCS_WIKI_TOKEN is not set; refusing to sync without a wiki token")

    env = dict(os.environ)
    env["GH_TOKEN"] = args.token

    changed = _read_changed_files(args.changed_files)
    previous = _fetch_checkpoint(args.repo, env)

    if is_already_synced(previous, args.head_sha):
        print(f"skip: {args.head_sha} is already synced")
        return 0
    if not is_technical(changed):
        print("skip: documentation-only change")
        return 0

    short = args.head_sha[:SHORT_LENGTH]
    branch = f"docs-sync/{short}"
    if _has_open_pr(args.repo, branch, env):
        print(f"skip: open sync PR already exists for {branch}")
        return 0

    checkpoint = build_checkpoint(
        previous,
        commit=args.head_sha,
        date=args.head_date,
        subject=args.head_subject,
        synced_at=datetime.now(timezone.utc).date().isoformat(),
    )

    with tempfile.TemporaryDirectory(prefix="docs-sync-") as tmpdir:
        clone_url = f"https://x-access-token:{args.token}@github.com/{args.repo}.git"
        clone_dir = str(Path(tmpdir) / "wiki")
        _run(["git", "clone", "--depth", "1", clone_url, clone_dir], env=env)
        # Resume after a partial run: if the sync branch was already pushed,
        # a fresh commit would make the push non-fast-forward. Skip the
        # write/commit/push entirely and go straight to opening the PR
        # (an existing open PR is already handled by the pre-check above).
        if not _remote_branch_exists(clone_dir, branch, env):
            _run(["git", "checkout", "-b", branch], cwd=clone_dir, env=env)
            Path(clone_dir, CHECKPOINT_PATH).write_text(
                json.dumps(checkpoint, indent=2) + "\n", encoding="utf-8"
            )
            _run(["git", "add", CHECKPOINT_PATH], cwd=clone_dir, env=env)
            _run(
                [
                    "git",
                    "-c",
                    "user.name=github-actions[bot]",
                    "-c",
                    "user.email=41898282+github-actions[bot]@users.noreply.github.com",
                    "commit",
                    "-m",
                    f"docs(sync): EERP dev {short}",
                ],
                cwd=clone_dir,
                env=env,
            )
            try:
                _run(["git", "push", "origin", branch], cwd=clone_dir, env=env)
            except SystemExit:
                # A previous partial run may already have pushed the branch and
                # opened the PR; treat that as success instead of failing loudly.
                if _has_open_pr(args.repo, branch, env):
                    print(f"skip: open sync PR already exists for {branch}")
                    return 0
                raise

        body_path = str(Path(tmpdir) / "pr-body.md")
        Path(body_path).write_text(render_pr_body(args.base_sha, args.head_sha, changed), encoding="utf-8")
        result = _run(
            [
                "gh",
                "pr",
                "create",
                "--repo",
                args.repo,
                "--base",
                "main",
                "--head",
                branch,
                "--title",
                f"docs(sync): EERP dev {short}",
                "--body-file",
                body_path,
            ],
            cwd=clone_dir,
            env=env,
        )
        print(result.stdout.strip())

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
