"""Offline resolver tests: no Docker daemon or registry required."""
import hashlib
import importlib.util
import io
import json
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("image_resolver", Path(__file__).with_name("image-resolver.py"))
resolver = importlib.util.module_from_spec(spec)
spec.loader.exec_module(resolver)
D1 = "sha256:" + "a" * 64
D2 = "sha256:" + "b" * 64


class Reply:
    def __init__(self, data, digest=None):
        self.body = json.dumps(data).encode()
        self.headers = {"Docker-Content-Digest": digest or "sha256:" + hashlib.sha256(self.body).hexdigest()}

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False

    def read(self):
        return self.body


def fixtures():
    child = {"schemaVersion": 2, "mediaType": "application/vnd.oci.image.manifest.v1+json",
             "config": {"digest": D1}}
    child_reply = Reply(child)
    index = {"schemaVersion": 2, "mediaType": "application/vnd.oci.image.index.v1+json", "manifests": [
        {"digest": child_reply.headers["Docker-Content-Digest"], "platform": {"os": "linux", "architecture": "arm64"}},
        {"digest": D2, "platform": {"os": "linux", "architecture": "amd64"}},
    ]}
    return Reply(index), child_reply


class ResolverTests(unittest.TestCase):
    def test_moving_channel_requires_matching_upstream_tag_and_platform(self):
        index, child = fixtures()
        wrong = Reply({"schemaVersion": 2, "mediaType": "application/vnd.oci.image.manifest.v1+json", "config": {"digest": D2}})

        def request(url, *_):
            tag = url.split("/manifests/")[-1]
            return {"latest": index, "v2.0.0": wrong, "v1.2.3": index,
                    child.headers["Docker-Content-Digest"]: child}[tag]

        with patch.object(resolver, "request", side_effect=request):
            result = resolver.resolve("lscr.io/linuxserver/sonarr:latest", "linux/arm64", ["v2.0.0", "v1.2.3"])
            self.assertEqual(result["reference"], "lscr.io/linuxserver/sonarr:v1.2.3")
            self.assertEqual(result["manifest_digest"], index.headers["Docker-Content-Digest"])
            self.assertEqual(result["platform_manifest_digest"], child.headers["Docker-Content-Digest"])
            self.assertEqual(result["config_digest"], D1)
            with self.assertRaisesRegex(ValueError, "No upstream version tag"):
                resolver.resolve("lscr.io/linuxserver/sonarr:latest", "linux/arm64", ["v2.0.0"])
            with self.assertRaisesRegex(ValueError, "No unique matching platform"):
                resolver.resolve("lscr.io/linuxserver/sonarr:latest", "linux/s390x", ["v1.2.3"])

    def test_manifest_rejects_unhashed_or_bad_bytes(self):
        index, _ = fixtures()
        with patch.object(resolver, "request", return_value=Reply(json.loads(index.body), D1)):
            with self.assertRaisesRegex(ValueError, "Unverified registry manifest"):
                resolver.manifest("example.com", "app", "latest")

    def test_single_manifest_cannot_prove_requested_platform(self):
        child = {"schemaVersion": 2, "mediaType": "application/vnd.oci.image.manifest.v1+json",
                 "config": {"digest": D1}}
        with self.assertRaisesRegex(ValueError, "No platform index"):
            resolver.platform_config("example.com", "app", D2, child, "linux/arm64")

    def test_pinned_tag_kept_and_digest_only_rejected(self):
        index, child = fixtures()
        with patch.object(resolver, "request", side_effect=[index, child]):
            result = resolver.resolve("example.com/app:1.2.3", "linux/arm64")
        self.assertEqual(result["reference"], "example.com/app:1.2.3")
        with self.assertRaisesRegex(ValueError, "Digest-only"):
            resolver.split_image("example.com/app@" + D1)
        with self.assertRaisesRegex(ValueError, "explicit channel"):
            resolver.split_image("example.com/app")

    def test_local_inspect_checks_both_platform_id_and_repository_digest(self):
        receipt = {"reference": "lscr.io/linuxserver/sonarr:v1.2.3", "config_digest": D1,
                   "manifest_digest": D2}
        good = {"Id": D1, "RepoDigests": ["lscr.io/linuxserver/sonarr@" + D2]}
        resolver.verify_inspect(receipt, good)
        with self.assertRaisesRegex(ValueError, "platform image ID"):
            resolver.verify_inspect(receipt, {**good, "Id": D2})
        with self.assertRaisesRegex(ValueError, "repository digest"):
            resolver.verify_inspect(receipt, {**good, "RepoDigests": ["other/sonarr@" + D2]})
        with self.assertRaisesRegex(ValueError, "repository digest"):
            resolver.verify_inspect(receipt, {**good, "RepoDigests": ["lscr.io/linuxserver/sonarr@" + D1]})

    def test_verify_cli_uses_supplied_json_without_docker(self):
        receipt = {"reference": "redis:8.8.0-alpine", "config_digest": D1, "manifest_digest": D2}
        inspected = [{"Id": D1, "RepoDigests": ["redis@" + D2]}]
        with tempfile.TemporaryDirectory() as root:
            path = Path(root)
            (path / "receipt.json").write_text(json.dumps(receipt))
            (path / "inspect.json").write_text(json.dumps(inspected))
            output = io.StringIO()
            with redirect_stdout(output):
                resolver.main(["verify-inspect", str(path / "receipt.json"), str(path / "inspect.json")])
            self.assertEqual(json.loads(output.getvalue()), {"verified": True, "reference": receipt["reference"]})


if __name__ == "__main__":
    unittest.main()
