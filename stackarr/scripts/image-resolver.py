#!/usr/bin/env python3
"""Read-only upstream tag resolution and local image-inspect verification.

This is deliberately not wired into Compose/update/apply. It never pulls,
recreates, or invokes Docker. A caller must supply Docker inspect JSON to verify.
"""
import argparse
import hashlib
import json
import re
import ssl
import sys
import urllib.error
import urllib.parse
import urllib.request

DIGEST = re.compile(r"sha256:[0-9a-f]{64}\Z")
VERSION = re.compile(r"(?:v|version-)?\d+\.\d+(?:\.\d+)?(?:[-.][\w.-]+)?\Z")
MOVING = frozenset(("latest", "stable", "release", "alpha"))
ACCEPT = ", ".join((
    "application/vnd.oci.image.index.v1+json",
    "application/vnd.docker.distribution.manifest.list.v2+json",
    "application/vnd.oci.image.manifest.v1+json",
    "application/vnd.docker.distribution.manifest.v2+json",
))


def split_image(image):
    if "@" in image:
        raise ValueError("Digest-only deployment references are not supported")
    if ":" not in image.rsplit("/", 1)[-1]:
        raise ValueError("Image must have an explicit channel or version tag")
    repo, tag = image.rsplit(":", 1)
    if not repo or not re.fullmatch(r"[\w./:-]+", repo) or not re.fullmatch(r"[\w.-]+", tag):
        raise ValueError("Invalid image reference")
    first, sep, rest = repo.partition("/")
    if "." in first or ":" in first or first == "localhost":
        if not sep or not rest:
            raise ValueError("Registry reference lacks a repository")
        registry, name = first, rest
    else:
        registry, name = "registry-1.docker.io", repo if sep else "library/" + repo
    if registry == "docker.io":
        registry = "registry-1.docker.io"
    return registry, name, tag


def request(url, headers=None):
    paths = ssl.get_default_verify_paths()
    if not paths.cafile and not paths.capath:
        try:
            import certifi
        except ImportError:
            context = ssl.create_default_context()
        else:
            context = ssl.create_default_context(cafile=certifi.where())
    else:
        context = ssl.create_default_context()
    try:
        return urllib.request.urlopen(urllib.request.Request(url, headers=headers or {}), timeout=12, context=context)
    except urllib.error.HTTPError as error:
        if error.code != 401:
            raise
        challenge = error.headers.get("Www-Authenticate", "")
        if not challenge.lower().startswith("bearer "):
            raise
        params = dict(re.findall(r'(\w+)="([^"]*)"', challenge))
        realm = params.pop("realm")
        if not realm.startswith("https://"):
            raise ValueError("Registry token endpoint must use HTTPS")
        with urllib.request.urlopen(realm + "?" + urllib.parse.urlencode(params), timeout=12, context=context) as response:
            token = json.load(response).get("token")
        if not token:
            raise ValueError("Registry did not issue an anonymous pull token")
        return urllib.request.urlopen(urllib.request.Request(url, headers={**(headers or {}), "Authorization": "Bearer " + token}), timeout=12, context=context)


def manifest(registry, name, tag):
    url = f"https://{registry}/v2/{name}/manifests/{urllib.parse.quote(tag, safe=':')}"
    with request(url, {"Accept": ACCEPT}) as response:
        body = response.read()
        digest = response.headers.get("Docker-Content-Digest", "")
    if not DIGEST.fullmatch(digest) or "sha256:" + hashlib.sha256(body).hexdigest() != digest:
        raise ValueError(f"Unverified registry manifest for {name}:{tag}")
    data = json.loads(body)
    if data.get("schemaVersion") != 2 or not isinstance(data.get("mediaType"), str):
        raise ValueError(f"Invalid manifest for {name}:{tag}")
    return digest, data


def platform_config(registry, name, digest, data, platform):
    os_name, architecture, *variant = platform.split("/")
    if not os_name or not architecture or len(variant) > 1:
        raise ValueError("Platform must be os/architecture[/variant]")
    if "manifests" in data:
        matches = [item for item in data["manifests"] if item.get("platform", {}).get("os") == os_name
                   and item.get("platform", {}).get("architecture") == architecture
                   and (not variant or item.get("platform", {}).get("variant") == variant[0])]
        if len(matches) != 1 or not DIGEST.fullmatch(matches[0].get("digest", "")):
            raise ValueError("No unique matching platform manifest")
        child_digest = matches[0]["digest"]
        actual, child = manifest(registry, name, child_digest)
        if actual != child_digest:
            raise ValueError("Child platform manifest digest differs")
    else:
        # A single-platform manifest has no platform descriptor. Do not claim
        # the caller's requested platform without independently reading its
        # config blob (not part of this bounded resolver).
        raise ValueError("No platform index to prove the requested platform")
    config = child.get("config", {}).get("digest", "")
    if not DIGEST.fullmatch(config):
        raise ValueError("Platform manifest lacks a config digest")
    return child_digest, config


def candidate_tags(registry, name):
    # Discovery is bounded; a truncated catalog is a hold, never a fallback.
    url = f"https://{registry}/v2/{name}/tags/list?n=1000"
    with request(url) as response:
        payload = json.load(response)
    tags = payload.get("tags") or []
    if not isinstance(tags, list):
        raise ValueError("Invalid registry tag catalog")
    recent = []
    if registry in ("registry-1.docker.io", "lscr.io"):
        try:
            with request(f"https://hub.docker.com/v2/repositories/{name}/tags?page_size=100&ordering=last_updated") as response:
                recent = [item["name"] for item in json.load(response)["results"]]
        except (urllib.error.HTTPError, urllib.error.URLError, ValueError, KeyError, TimeoutError):
            pass
    elif registry == "ghcr.io":
        try:
            with request(f"https://api.github.com/repos/{name}/releases/latest", {"User-Agent": "Stackarr-image-resolver"}) as response:
                tag = json.load(response)["tag_name"]
            recent = [tag, tag.removeprefix("v")]
        except (urllib.error.HTTPError, urllib.error.URLError, ValueError, KeyError, TimeoutError):
            pass
    return [tag for tag in dict.fromkeys(recent + tags) if isinstance(tag, str) and VERSION.fullmatch(tag)][:24]


def resolve(image, platform, candidates=None):
    registry, name, channel = split_image(image)
    channel_digest, channel_manifest = manifest(registry, name, channel)
    if channel in MOVING:
        tags = candidate_tags(registry, name) if candidates is None else candidates
        matching = []
        for tag in tags:
            if not VERSION.fullmatch(tag) or tag in MOVING:
                continue
            try:
                digest, _ = manifest(registry, name, tag)
            except (urllib.error.HTTPError, urllib.error.URLError, ValueError, TimeoutError):
                continue
            if digest == channel_digest:
                matching.append(tag)
        if not matching:
            raise ValueError("No upstream version tag matches the channel manifest; refusing digest-only fallback")
        # Vendor build tags carry more information than an app-only alias.
        tag = max(matching, key=lambda value: (len(value), value))
    elif VERSION.fullmatch(channel):
        tag = channel
    else:
        raise ValueError("Image tag is neither a supported channel nor an exact version")
    child, config = platform_config(registry, name, channel_digest, channel_manifest, platform)
    return {"source": image, "reference": image.rsplit(":", 1)[0] + ":" + tag,
            "manifest_digest": channel_digest, "platform": platform,
            "platform_manifest_digest": child, "config_digest": config}


def verify_inspect(receipt, inspect):
    """Check a locally supplied `docker image inspect` record without running Docker."""
    registry, name, tag = split_image(receipt["reference"])
    if not VERSION.fullmatch(tag) or not DIGEST.fullmatch(receipt["manifest_digest"]):
        raise ValueError("Receipt requires an exact tag and manifest digest")
    if inspect.get("Id") != receipt["config_digest"]:
        raise ValueError("Local platform image ID differs from upstream config digest")
    digests = inspect.get("RepoDigests") or []
    for item in digests:
        try:
            repo, digest = item.rsplit("@", 1)
            other_registry, other_name, _ = split_image(repo + ":placeholder")
        except (ValueError, TypeError, AttributeError):
            continue
        if (other_registry, other_name, digest) == (registry, name, receipt["manifest_digest"]):
            return
    raise ValueError("Local repository digest differs from upstream manifest")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    lookup = commands.add_parser("resolve", help="read registry, print verified exact-tag receipt")
    lookup.add_argument("image")
    lookup.add_argument("--platform", required=True, help="os/architecture[/variant]")
    verify = commands.add_parser("verify-inspect", help="verify a saved receipt against supplied image-inspect JSON")
    verify.add_argument("receipt")
    verify.add_argument("inspect")
    args = parser.parse_args(argv)
    if args.command == "resolve":
        result = resolve(args.image, args.platform)
    else:
        with open(args.receipt) as stream:
            receipt = json.load(stream)
        with open(args.inspect) as stream:
            inspected = json.load(stream)
        if isinstance(inspected, list):
            if len(inspected) != 1:
                raise ValueError("Expected exactly one image-inspect record")
            inspected = inspected[0]
        if not isinstance(inspected, dict):
            raise ValueError("Expected an image-inspect JSON object")
        verify_inspect(receipt, inspected)
        result = {"verified": True, "reference": receipt["reference"]}
    print(json.dumps(result, indent=2, sort_keys=True))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, OSError, urllib.error.URLError, TimeoutError) as error:
        print(f"Image resolution failed: {error}", file=sys.stderr)
        sys.exit(1)
