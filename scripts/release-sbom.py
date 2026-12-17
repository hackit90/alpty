#!/usr/bin/env python3
"""Print a reproducible CycloneDX 1.6 inventory of both release lockfiles.

Python 3.11+. Includes build, test, optional and platform-specific packages.
Checksums cover package archives, not installed or linked binaries.
"""
import base64
import json
from pathlib import Path
import tomllib
from urllib.parse import quote

APP = Path(__file__).resolve().parents[1] / "apps" / "desktop"


def build():
    npm = json.loads((APP / "package-lock.json").read_bytes())
    rust = tomllib.loads((APP / "src-tauri/Cargo.lock").read_text(encoding="utf8"))
    version = npm["version"]
    components = {}

    def add(ecosystem, name, version, algorithm, digest):
        package = "pkg:" + ecosystem + "/" + quote(name, safe="/") + "@" + quote(version, safe="")
        component = {
            "type": "library",
            "name": name,
            "version": version,
            "bom-ref": package,
            "purl": package,
            "hashes": [{"alg": algorithm, "content": digest}],
        }
        if components.setdefault(package, component) != component:
            raise ValueError(f"Package archive mismatch for {package}")

    for path, pkg in npm["packages"].items():
        if not path:
            continue
        name = pkg.get("name", path.split("node_modules/")[-1])
        algorithm, digest = pkg["integrity"].split("-", 1)
        add("npm", name, pkg["version"], {"sha512": "SHA-512", "sha256": "SHA-256"}[algorithm],
            base64.b64decode(digest, validate=True).hex())

    root_found = False
    for pkg in rust["package"]:
        if pkg["name"] == "alpty" and pkg["version"] == version and "source" not in pkg:
            root_found = True
            continue
        if pkg.get("source") != "registry+https://github.com/rust-lang/crates.io-index":
            raise ValueError(f"Unreviewed package source for {pkg['name']}")
        add("cargo", pkg["name"], pkg["version"], "SHA-256", pkg["checksum"])
    if not root_found:
        raise ValueError("Mismatched release versions")

    return {
        "$schema": "http://cyclonedx.org/schema/bom-1.6.schema.json",
        "bomFormat": "CycloneDX",
        "specVersion": "1.6",
        "version": 1,
        "metadata": {"component": {"type": "application", "name": "Alpine Ty", "version": version}},
        "components": [components[k] for k in sorted(components)],
    }


if __name__ == "__main__":
    print(json.dumps(build(), indent=2))
