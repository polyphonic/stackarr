# Exact-image resolver (read-only slice)

`stackarr/scripts/image-resolver.py` reads upstream registry manifests and emits a JSON receipt for an exact upstream version tag. It does **not** read Stackarr settings, write an image ledger, pull an image, run Docker, change Compose, or deploy anything.

```sh
python3 stackarr/scripts/image-resolver.py resolve redis:8.8.0-alpine --platform linux/arm64
python3 stackarr/scripts/image-resolver.py resolve lscr.io/linuxserver/sonarr:latest --platform linux/amd64
python3 stackarr/scripts/image-resolver.py verify-inspect receipt.json image-inspect.json
```

The first command accepts an exact pinned version unchanged. For a moving channel, the resolver discovers candidate version tags and requires the candidate's **same-repository manifest bytes/digest** to equal the channel's. It fails closed if no matching version tag is found; it does not invent an alias or emit a digest-only runtime reference. The receipt includes the source, exact reference, index digest, selected platform manifest digest, and config digest. The verification command compares a caller-supplied `docker image inspect` JSON record's `Id` to the platform config digest and its `RepoDigests` to the upstream repository/index digest. The caller, not this script, is responsible for obtaining the inspect record and ensuring the tag was not moved after resolution. Do not treat a receipt alone as proof of a running container.

**Not activated:** Compose overrides and startup bootstrap; updater/service-apply/dashboard/CLI wiring; persistent ledger, rollback, adoption and runtime readback; platform/variant discovery from the installed Docker context; retention and upgrade-path policy. Those require separate scoped, tested integration before any deployment. WARP, cloudflared, VPN attachment, and Cloudflare route behavior are explicitly outside this slice.

Offline tests: `python3 -m unittest discover -s stackarr/scripts -p test_image_resolver.py -v`.
