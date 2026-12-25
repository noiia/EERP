import unittest
from classify import is_documentation_only, is_technical

class TestClassify(unittest.TestCase):
    def test_empty_is_documentation_only_and_not_technical(self):
        self.assertTrue(is_documentation_only([]))
        self.assertFalse(is_technical([]))

    def test_docs_and_markdown_only(self):
        self.assertTrue(is_documentation_only(["docs/adr/ADR-099-x.md", "README.md", "CLAUDE.md", "core/README.md"]))
        self.assertFalse(is_technical(["docs/adr/ADR-099-x.md"]))

    def test_pipeline_own_files_only(self):
        self.assertTrue(is_documentation_only(["tools/docs-pipeline/classify.py", ".github/workflows/docs-site.yml"]))

    def test_any_technical_path_wins(self):
        self.assertFalse(is_documentation_only(["docs/x.md", "core/internal/app/app.go"]))
        self.assertTrue(is_technical(["docs/x.md", "core/internal/app/app.go"]))
        self.assertTrue(is_technical(["compose.yml"]))
        self.assertTrue(is_technical([".github/services.json"]))
