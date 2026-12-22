import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import publish_release as releases


class ProductReleaseTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.file = self.root / "SHA256SUMS"
        self.file.write_bytes(b"checksums")
        self.asset = {"name": self.file.name, "state": "uploaded", "size": 9,
                      "digest": "sha256:" + releases.sha256(self.file)}
        self.version = "1.2.3-nightly.1"
        self.draft = {"tagName": "v" + self.version, "isDraft": True, "isPrerelease": True, "assets": []}
        self.ready = {**self.draft, "assets": [self.asset]}
        self.public = {**self.ready, "isDraft": False}
        self.run = patch.object(releases.subprocess, "run").start()
        self.view = patch.object(releases, "view").start()
        self.addCleanup(patch.stopall)

    def publish(self, *states):
        self.view.side_effect = states
        releases.publish(self.root, "nightly", self.version, "v1.2.2-nightly.4")
        return [call.args[0][2] for call in self.run.call_args_list]

    def test_nightly_is_hidden_until_the_full_set_is_verified(self):
        self.assertEqual(self.publish(None, self.draft, self.ready, self.public), ["create", "upload", "edit"])
        args = self.run.call_args_list[0].args[0]
        for flag in ["--draft", "--prerelease", "--verify-tag", "--generate-notes", "--notes-start-tag"]:
            self.assertIn(flag, args)

    def test_recover_incomplete_upload_without_replacing_notes(self):
        broken = {**self.draft, "assets": [{**self.asset, "state": "starter", "size": 0}]}
        self.assertEqual(self.publish(broken, self.ready, self.public), ["delete-asset", "upload", "edit"])

    def test_feed_retry_does_not_modify_product_release(self):
        self.assertEqual(self.publish(self.public), [])

    def test_fail_closed_on_wrong_or_incomplete_assets(self):
        for change in [{"size": 0}, {"digest": None}, {"name": "extra"}, {"state": "starter"}]:
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.publish({**self.public, "assets": [{**self.asset, **change}]})
        self.run.assert_not_called()
        with self.assertRaises(ValueError):
            self.publish(self.draft, self.draft)
        self.assertEqual(self.run.call_count, 1)
        self.assertEqual(self.run.call_args.args[0][2], "upload")
