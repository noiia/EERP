"""Classify a changed-file list for the documentation website pipeline.

Documentation-only changes (markdown, docs/, or the pipeline's own files)
must not trigger a wiki sync; any other path is a technical upgrade.
Pure functions only: the workflow and the tests import these directly.
"""

DOCS_PREFIX = "docs/"
PIPELINE_PREFIXES = ("tools/docs-pipeline/",)
PIPELINE_WORKFLOW = ".github/workflows/docs-site.yml"


def _is_documentation(path: str) -> bool:
    return (
        path.startswith(DOCS_PREFIX)
        or path.endswith(".md")
        or path == PIPELINE_WORKFLOW
        or any(path.startswith(prefix) for prefix in PIPELINE_PREFIXES)
    )


def is_documentation_only(paths: list[str]) -> bool:
    return all(_is_documentation(path) for path in paths)


def is_technical(paths: list[str]) -> bool:
    return bool(paths) and not is_documentation_only(paths)
