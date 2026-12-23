import unittest
from sync import build_checkpoint, is_already_synced, render_pr_body

class TestCheckpoint(unittest.TestCase):
    PREV = {
        "$comment": "keep me", "repository": "https://github.com/noiia/EERP.git",
        "branch": "dev", "eerp_dev_commit": "81b96d50130b846ab362c8f04029f7032b141798",
        "eerp_dev_commit_short": "81b96d5", "eerp_dev_commit_date": "2026-06-27T16:02:41+02:00",
        "eerp_dev_commit_subject": "old", "synced_at": "2026-06-28", "notes": "keep me too",
    }

    def test_rewrite_updates_only_sync_fields(self):
        out = build_checkpoint(self.PREV, commit="a" * 40, date="2026-12-23T10:00:00+01:00",
                               subject="Merge pull request #1", synced_at="2026-12-23")
        self.assertEqual(out["eerp_dev_commit"], "a" * 40)
        self.assertEqual(out["eerp_dev_commit_short"], "aaaaaaa")
        self.assertEqual(out["eerp_dev_commit_date"], "2026-12-23T10:00:00+01:00")
        self.assertEqual(out["eerp_dev_commit_subject"], "Merge pull request #1")
        self.assertEqual(out["synced_at"], "2026-12-23")
        self.assertEqual(out["notes"], "keep me too")
        self.assertEqual(out["$comment"], "keep me")
        self.assertEqual(self.PREV["eerp_dev_commit"], "81b96d50130b846ab362c8f04029f7032b141798")

    def test_already_synced(self):
        self.assertTrue(is_already_synced(self.PREV, self.PREV["eerp_dev_commit"]))
        self.assertFalse(is_already_synced(self.PREV, "b" * 40))

    def test_pr_body_lists_files_and_instruction(self):
        body = render_pr_body("81b96d5", "a" * 40, ["core/internal/app/app.go"])
        self.assertIn("core/internal/app/app.go", body)
        self.assertIn("update affected pages", body.lower())
