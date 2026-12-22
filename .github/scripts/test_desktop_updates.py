import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError, URLError

import desktop_updates as updates


def by_key(key):
    return next(target for target in updates.TARGETS if target.key == key)


class DesktopUpdateTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.build = self.root / "build"
        self.final = self.root / "final"
        self.build.mkdir()
        self.channel = "nightly"
        self.version = "1.2.3-nightly.4"

    def manifest(self, target, version=None, finalized=False):
        version = version or self.version
        return {
            "schemaVersion": 1,
            "identifier": "ai.thinkrail.app",
            "channel": updates.channel_details(self.channel)[0],
            "version": version,
            "hash": f"hash{target.arch}",
            "platform": target.platform,
            "arch": target.arch,
            "artifact": {
                "file": updates.finalized_archive_name(self.channel, target, version)
                if finalized
                else updates.raw_archive_name(self.channel, target),
                "retainedArtifactField": target.platform,
            },
            "retainedFrameworkField": {"value": target.key},
        }

    def populate(self):
        for target in updates.TARGETS:
            (self.build / updates.manifest_name(self.channel, target)).write_text(
                json.dumps(self.manifest(target))
            )
            (self.build / updates.raw_archive_name(self.channel, target)).write_bytes(
                f"raw:{target.key}".encode()
            )

    def test_desktop_targets_include_both_macos_architectures(self):
        self.assertEqual(
            [(target.key, target.platform, target.arch, target.macos) for target in updates.TARGETS],
            [
                ("macos-arm64", "macos", "arm64", True),
                ("macos-x64", "macos", "x64", True),
                ("win-x64", "win", "x64", False),
                ("linux-x64", "linux", "x64", False),
                ("linux-arm64", "linux", "arm64", False),
            ],
        )

    def stage(self, target):
        cli, installer = updates.DOWNLOADS[target.key]
        files = self.build / f"thinkrail-{cli}", self.build / f"thinkrail-desktop-{installer}"
        for path in files:
            path.write_bytes(path.name.encode())
        staged = self.root / target.key
        updates.stage(*files, self.build / updates.manifest_name(self.channel, target),
                      self.build / updates.raw_archive_name(self.channel, target),
                      self.channel, self.version, staged)
        self.final.mkdir(exist_ok=True)
        for path in staged.iterdir():
            path.rename(self.final / path.name)

    def test_staging_preserves_verified_bytes_and_rewrites_only_the_archive_name(self):
        self.finalized_feed()
        assets = updates.collect_local_assets(self.final, self.channel, self.version)
        for target in updates.TARGETS:
            self.assertEqual(assets["documents"][target], self.manifest(target, finalized=True))
            self.assertEqual(assets["archives"][target].read_bytes(), f"raw:{target.key}".encode())
        extra = self.final / "unsigned.exe"
        extra.touch()
        with self.assertRaisesRegex(ValueError, "unexpected release assets"):
            updates.collect_local_assets(self.final, self.channel, self.version)
        extra.unlink()
        (self.final / "thinkrail-windows-x64.exe").unlink()
        with self.assertRaisesRegex(ValueError, "not a regular file"):
            updates.collect_local_assets(self.final, self.channel, self.version)

    def test_staging_rejects_wrong_architecture(self):
        self.populate()
        intel = by_key("macos-x64")
        path = self.build / updates.manifest_name(self.channel, intel)
        path.write_text(json.dumps(self.manifest(by_key("macos-arm64"))))
        with self.assertRaisesRegex(ValueError, "arch is 'arm64'"):
            self.stage(intel)

    def test_finalized_app_identity_must_match_the_macos_manifest(self):
        self.populate()
        for key in ("macos-arm64", "macos-x64"):
            with self.subTest(key=key):
                entry = by_key(key)
                manifest_path = self.build / updates.manifest_name(self.channel, entry)
                app = self.root / key / "ThinkRail-canary.app"
                resources = app / "Contents" / "Resources"
                resources.mkdir(parents=True)
                document = self.manifest(entry)
                identity = {
                    field: document[field] for field in ("identifier", "channel", "version", "hash")
                }
                identity["baseUrl"] = (
                    "https://github.com/JetBrains/thinkrail/releases/download/desktop-updates"
                )
                (resources / "version.json").write_text(json.dumps(identity))
                self.assertEqual(
                    updates.validate_app_identity(
                        app, manifest_path, self.channel, self.version
                    )["hash"],
                    document["hash"],
                )
                identity["hash"] = "older"
                (resources / "version.json").write_text(json.dumps(identity))
                with self.assertRaisesRegex(ValueError, "metadata has"):
                    updates.validate_app_identity(
                        app, manifest_path, self.channel, self.version
                    )

    def test_finalized_app_identity_is_checked_against_its_own_macos_architecture(self):
        self.populate()
        app = self.root / "ThinkRail-canary.app"
        (app / "Contents" / "Resources").mkdir(parents=True)
        intel = self.build / updates.manifest_name(self.channel, by_key("macos-x64"))
        intel.write_text(json.dumps(self.manifest(by_key("macos-arm64"))))
        with self.assertRaisesRegex(ValueError, "arch is 'arm64', expected 'x64'"):
            updates.validate_app_identity(app, intel, self.channel, self.version)
        windows = self.build / updates.manifest_name(self.channel, by_key("win-x64"))
        with self.assertRaisesRegex(ValueError, "not a macOS nightly update manifest"):
            updates.validate_app_identity(app, windows, self.channel, self.version)

    def candidate_documents(self, version=None):
        return {
            target: self.manifest(target, version=version, finalized=True)
            for target in updates.TARGETS
        }

    def test_promotion_is_forward_only_idempotent_and_repairs_interruption(self):
        candidate = self.candidate_documents()
        self.assertEqual(
            updates.promotion_targets({}, candidate, self.channel),
            list(updates.TARGETS),
        )
        self.assertEqual(
            updates.promotion_targets(candidate, candidate, self.channel), []
        )
        older = self.candidate_documents("1.2.3-nightly.3")
        interrupted = {
            by_key("macos-arm64"): candidate[by_key("macos-arm64")],
            by_key("macos-x64"): candidate[by_key("macos-x64")],
            by_key("win-x64"): older[by_key("win-x64")],
        }
        self.assertEqual(
            updates.promotion_targets(interrupted, candidate, self.channel),
            [by_key("win-x64"), by_key("linux-x64"), by_key("linux-arm64")],
        )
        intel = by_key("macos-x64")
        without_intel = {key: value for key, value in older.items() if key != intel}
        self.assertEqual(
            updates.promotion_targets(without_intel, candidate, self.channel),
            list(updates.TARGETS),
        )
        same_without_intel = {key: value for key, value in candidate.items() if key != intel}
        self.assertEqual(
            updates.promotion_targets(same_without_intel, candidate, self.channel), [intel]
        )
        with self.assertRaisesRegex(ValueError, "all desktop targets"):
            updates.promotion_targets({}, same_without_intel, self.channel)
        newer = self.candidate_documents("1.2.3-nightly.5")
        with self.assertRaisesRegex(ValueError, "stale nightly promotion"):
            updates.promotion_targets(
                {updates.TARGETS[0]: newer[updates.TARGETS[0]]},
                candidate,
                self.channel,
            )
        changed = self.candidate_documents()
        changed[updates.TARGETS[0]] = dict(changed[updates.TARGETS[0]])
        changed[updates.TARGETS[0]]["hash"] = "different"
        with self.assertRaisesRegex(ValueError, "different metadata"):
            updates.promotion_targets(changed, candidate, self.channel)

    def test_immutable_archive_reuses_equal_bytes_and_rejects_conflicts(self):
        archive = self.root / "archive.tar.zst"
        archive.write_bytes(b"candidate")
        with patch.object(updates, "public_asset_state", return_value=True), patch.object(
            updates, "upload_asset"
        ) as upload:
            updates.ensure_archive("JetBrains/thinkrail", archive)
        upload.assert_not_called()
        with patch.object(updates, "public_asset_state", return_value=False), patch.object(
            updates, "upload_asset"
        ) as upload:
            with self.assertRaisesRegex(ValueError, "different bytes"):
                updates.ensure_archive("JetBrains/thinkrail", archive)
        upload.assert_not_called()

    def test_archive_upload_retries_recheck_ambiguous_completion_and_are_bounded(self):
        archive = self.root / "archive.tar.zst"
        archive.write_bytes(b"candidate")
        failure = subprocess.CompletedProcess([], 1, stdout=b"", stderr=b"upload failed")
        with patch.object(updates, "public_asset_state", side_effect=[None, True]), patch.object(
            updates, "upload_asset", return_value=failure
        ) as upload, patch.object(updates.time, "sleep") as sleep:
            updates.ensure_archive("JetBrains/thinkrail", archive)
        self.assertEqual(upload.call_count, 1)
        self.assertEqual(sleep.call_count, 1)

        with patch.object(updates, "public_asset_state", return_value=None), patch.object(
            updates, "upload_asset", return_value=failure
        ) as upload, patch.object(updates.time, "sleep") as sleep:
            with self.assertRaisesRegex(RuntimeError, "failed to upload immutable"):
                updates.ensure_archive("JetBrains/thinkrail", archive)
        self.assertEqual(upload.call_count, 3)
        self.assertEqual(sleep.call_count, 2)

    def test_promote_uploads_all_archives_before_manifests(self):
        self.finalized_feed()
        order = []
        with patch.object(updates, "ensure_technical_release") as release, patch.object(
            updates, "read_current_manifests", return_value=({}, {})
        ), patch.object(
            updates, "ensure_archive", side_effect=lambda _repo, path: order.append(("archive", path.name))
        ), patch.object(
            updates, "replace_manifest", side_effect=lambda _repo, path: order.append(("manifest", path.name))
        ):
            updates.promote(self.final, self.channel, self.version, "a" * 40)
        release.assert_called_once_with("JetBrains/thinkrail", "a" * 40)
        self.assertEqual([kind for kind, _name in order], ["archive"] * 5 + ["manifest"] * 5)
        self.assertEqual(
            {name for kind, name in order if kind == "manifest"},
            {updates.manifest_name(self.channel, entry) for entry in updates.TARGETS},
        )

    def test_manifest_replacement_retry_is_bounded(self):
        manifest = self.root / "canary-win-x64-update.json"
        manifest.write_text("{}")
        failure = subprocess.CompletedProcess([], 1, stdout=b"", stderr=b"upload failed")
        with patch.object(updates, "upload_asset", return_value=failure) as upload, patch.object(
            updates, "verify_public_asset", side_effect=RuntimeError("not found")
        ), patch.object(updates.time, "sleep") as sleep:
            with self.assertRaisesRegex(RuntimeError, "failed to replace"):
                updates.replace_manifest("JetBrains/thinkrail", manifest)
        self.assertEqual(upload.call_count, 3)
        self.assertEqual(sleep.call_count, 2)

    def test_release_mutability_and_missing_asset_errors_fail_closed(self):
        immutable = {
            "tag_name": updates.TECHNICAL_TAG,
            "draft": False,
            "prerelease": True,
            "immutable": True,
        }
        with patch.object(updates, "gh_json", return_value=immutable):
            with self.assertRaisesRegex(ValueError, "protections must not be disabled"):
                updates.ensure_technical_release("JetBrains/thinkrail", "a" * 40)

        destination = self.root / "download"
        not_found = HTTPError("url", 404, "not found", None, None)
        with patch.object(updates, "urlopen", side_effect=not_found):
            self.assertFalse(
                updates.download_public_asset("JetBrains/thinkrail", "missing", destination)
            )
        denied = HTTPError("url", 403, "denied", None, None)
        with patch.object(updates, "urlopen", side_effect=denied):
            with self.assertRaisesRegex(RuntimeError, "HTTP 403"):
                updates.download_public_asset("JetBrains/thinkrail", "denied", destination)
        with patch.object(updates, "urlopen", side_effect=URLError("offline")):
            with self.assertRaisesRegex(RuntimeError, "offline"):
                updates.download_public_asset("JetBrains/thinkrail", "offline", destination)

    def finalized_feed(self):
        self.populate()
        for target in updates.TARGETS:
            self.stage(target)
        return {path.name: path.read_bytes() for path in self.final.iterdir()}

    def public_feed(self, assets):
        def download(_repository, name, destination):
            if name not in assets:
                return False
            Path(destination).write_bytes(assets[name])
            return True

        return patch.object(updates, "download_public_asset", side_effect=download)

    def feed_manifests(self, channel, version, document_hash="advertised"):
        sdk_channel, _app = updates.channel_details(channel)
        return {
            updates.manifest_name(channel, target): json.dumps({
                "schemaVersion": 1,
                "identifier": "ai.thinkrail.app",
                "channel": sdk_channel,
                "version": version,
                "hash": document_hash,
                "platform": target.platform,
                "arch": target.arch,
                "artifact": {"file": updates.finalized_archive_name(channel, target, version)},
            }).encode()
            for target in updates.TARGETS
        }

    def check(self):
        updates.check_promotion(self.final, self.channel, self.version)

    def test_check_rejects_a_reused_version_before_anything_is_published(self):
        self.finalized_feed()
        with self.public_feed(self.feed_manifests(self.channel, self.version)), patch.object(
            updates, "run_command"
        ) as command:
            with self.assertRaisesRegex(ValueError, "already advertises 1.2.3-nightly.4 with different metadata"):
                self.check()
        command.assert_not_called()

    def test_check_accepts_new_versions_and_identical_reruns(self):
        assets = self.finalized_feed()
        for feed in ({}, self.feed_manifests(self.channel, "1.2.3-nightly.3"), assets):
            with self.subTest(names=sorted(feed)[:1]), self.public_feed(feed), patch.object(
                updates, "run_command"
            ) as command:
                self.check()
            command.assert_not_called()

    def test_check_rejects_stale_versions_and_conflicting_archives(self):
        assets = self.finalized_feed()
        with self.public_feed(self.feed_manifests(self.channel, "1.2.3-nightly.5")):
            with self.assertRaisesRegex(ValueError, "stale nightly promotion"):
                self.check()
        archive = updates.finalized_archive_name(self.channel, by_key("win-x64"), self.version)
        conflict = {**self.feed_manifests(self.channel, "1.2.3-nightly.3"), archive: b"other bytes"}
        self.assertIn(archive, assets)
        with self.public_feed(conflict):
            with self.assertRaisesRegex(ValueError, f"{archive} already exists with different bytes"):
                self.check()

    def test_advertised_versions_report_each_channels_highest_feed_version(self):
        feed = {
            **self.feed_manifests("nightly", "1.2.3-nightly.4"),
            **self.feed_manifests("stable", "1.2.2"),
        }
        lagging = updates.manifest_name("nightly", by_key("linux-x64"))
        feed[lagging] = self.feed_manifests("nightly", "1.2.3-nightly.3")[lagging]
        with self.public_feed(feed):
            self.assertEqual(updates.advertised_versions(), ["v1.2.3-nightly.4", "v1.2.2"])
        with self.public_feed({}):
            self.assertEqual(updates.advertised_versions(), [])
        with self.public_feed(self.feed_manifests("stable", "2.0.0")):
            self.assertEqual(updates.advertised_versions(), ["v2.0.0"])

    def test_advertised_versions_retry_transient_reads_then_fail_closed(self):
        manifests = self.feed_manifests("nightly", "1.2.3-nightly.4")
        calls = []

        def flaky(_repository, name, destination):
            calls.append(name)
            if calls.count(name) == 1:
                raise RuntimeError("public download failed: HTTP 502")
            if name not in manifests:
                return False
            Path(destination).write_bytes(manifests[name])
            return True

        with patch.object(updates, "download_public_asset", side_effect=flaky), patch.object(
            updates.time, "sleep"
        ):
            self.assertEqual(updates.advertised_versions(), ["v1.2.3-nightly.4"])
        with patch.object(
            updates, "download_public_asset", side_effect=RuntimeError("offline")
        ), patch.object(updates.time, "sleep") as sleep:
            with self.assertRaisesRegex(RuntimeError, "offline"):
                updates.advertised_versions()
        self.assertEqual(sleep.call_count, 2)
        malformed = dict(manifests)
        name = updates.manifest_name("nightly", updates.TARGETS[0])
        malformed[name] = json.dumps({"version": "1.2.3-nightly.4"}).encode()
        with self.public_feed(malformed):
            with self.assertRaises(ValueError):
                updates.advertised_versions()

    def test_versioned_names_keep_the_electrobun_prefix_and_suffix(self):
        expected = {
            "macos-arm64": "canary-macos-arm64-ThinkRail-canary-1.2.3-nightly.4.app.tar.zst",
            "macos-x64": "canary-macos-x64-ThinkRail-canary-1.2.3-nightly.4.app.tar.zst",
            "win-x64": "canary-win-x64-ThinkRail-canary-1.2.3-nightly.4.tar.zst",
            "linux-x64": "canary-linux-x64-ThinkRail-canary-1.2.3-nightly.4.tar.zst",
            "linux-arm64": "canary-linux-arm64-ThinkRail-canary-1.2.3-nightly.4.tar.zst",
        }
        self.assertEqual(
            {
                target.key: updates.finalized_archive_name(
                    self.channel, target, self.version
                )
                for target in updates.TARGETS
            },
            expected,
        )
        self.assertEqual(
            updates.finalized_archive_name("stable", updates.TARGETS[0], "2.0.0"),
            "stable-macos-arm64-ThinkRail-2.0.0.app.tar.zst",
        )
        self.assertEqual(
            updates.finalized_archive_name("stable", by_key("macos-x64"), "2.0.0"),
            "stable-macos-x64-ThinkRail-2.0.0.app.tar.zst",
        )
        self.assertEqual(
            updates.manifest_name("nightly", by_key("macos-x64")), "canary-macos-x64-update.json"
        )
        with self.assertRaisesRegex(ValueError, "invalid stable release version"):
            updates.version_key("stable", "2.0.0-nightly.1")


if __name__ == "__main__":
    unittest.main()
