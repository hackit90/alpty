#!/usr/bin/env python3
"""Regenerate the bundled Rust notices with Python 3.10+ and Cargo.

Uses locked Cargo package metadata for all desktop targets. Some published
crates omit workspace licenses. Only those missing texts require a separate
download from the pinned upstream commits below.
"""

import hashlib
import json
from pathlib import Path
import re
import subprocess
from urllib.request import urlopen

APP = Path(__file__).resolve().parents[1] / "apps" / "desktop" / "src-tauri"
OUTPUT = APP / "THIRD-PARTY-RUST.txt"
TARGETS = (
    "aarch64-unknown-linux-gnu",
    "x86_64-unknown-linux-gnu",
    "aarch64-apple-darwin",
    "x86_64-apple-darwin",
    "x86_64-pc-windows-msvc",
    "x86_64-pc-windows-gnu",
)
NOTICE = re.compile(r"(?:licen[cs]es?|copying|copyright|notices?|unlicense)(?:[._-].*)?", re.I)
EXTENSIONS = {
    "", ".md", ".txt", ".spdx", ".mit", ".0", ".1", ".2", ".bsd-3-clause",
    ".info-zip", ".gpl", ".lgpl", ".0_with_llvm-exception",
}
# The two 0.10.0 manifests omit the repository. Their .cargo_vcs_info.json
# files identify the same commit, with libappindicator-sys in its sys/ folder.
INDICATOR_SOURCE = "https://github.com/tauri-apps/libappindicator-rs/tree/d9cfa26a20f9f1f91869d0253acd7d5adeda9999"
# The same workspace licenses are missing from several crates with identical terms.
UPSTREAM = {
    "https://github.com/OpenByteDev/dlopen2": (
        "cc80e4a0a90d499b677fdf7743699b4b3a43a989/LICENSE",
        "39fa265207450e77c62e90c5594a06c085b655d8374c7ced4bf7894b6bd95dd2",
    ),
    "https://github.com/kobzol/rust-delegate": (
        "b129d4cbf4cc499eff7743365dcb0fe5d8d2e820/LICENSE-MIT",
        "be7ee8aa49dc586023669a0c600a0536fce6a9f61264a53a67cdd842564ed899",
    ),
    "https://github.com/madsmtm/objc2": (
        "7b1abfd750a2cacaea71d6a56ecfb83cb7de560b/LICENSE.md",
        "7f976f7e9cb2d87df7230606feb932c3f21ac0e664045a775b600046ff850c54",
    ),
    "https://github.com/wravery/webview2-rs": (
        "edc2caf886175ccaebe86078c9cfe1ae2a187328/LICENSE",
        "0dcf41516e608bbcb6cdc5229feb7b86fe4a643b85e7df251133c93408fdac73",
    ),
}


def packages():
    found = {}
    for target in TARGETS:
        raw = subprocess.check_output(
            ["cargo", "metadata", "--locked", "--format-version", "1", "--filter-platform", target],
            cwd=APP,
        )
        for item in json.loads(raw)["packages"]:
            if item["source"] is None:
                continue  # workspace
            if item["source"] != "registry+https://github.com/rust-lang/crates.io-index":
                raise ValueError(f"Review non-registry source for {item['name']}")
            key = item["name"], item["version"]
            found.setdefault(key, (item, []))[1].append(target)
    return dict(sorted(found.items()))


def read_notice(path):
    if path.suffix.lower() not in EXTENSIONS or path.is_symlink():
        raise ValueError(f"Review unexpected license file {path.name}")
    return path.read_text(encoding="utf-8-sig").strip()


def main():
    data = packages()
    # Reuse identical license texts from the same project or from a bundled
    # copy of the standard form where the crate supplies only an SPDX ID.
    paths = {name: Path(info["manifest_path"]).parent for (name, _), (info, _) in data.items()}
    apache = read_notice(paths["zeroize"] / "LICENSE-APACHE")
    mit = read_notice(paths["anyhow"] / "LICENSE-MIT")
    mpl = read_notice(paths["cssparser"] / "LICENSE")
    fallback = {
        "alloc-stdlib": read_notice(paths["alloc-no-stdlib"] / "LICENSE"),
        "tauri-plugin": read_notice(paths["tauri"] / "LICENSE-MIT"),
        "winapi-x86_64-pc-windows-gnu": read_notice(paths["winapi"] / "LICENSE-MIT"),
        "selectors": mpl,
        # These dual-licensed crates omit their workspace license files.
        "asn1-rs-impl": apache,
        "ironrdp-bulk": apache,
        "ironrdp-rdpei": apache,
        "winscard": apache,
    }
    downloaded = {}
    index, texts = [], {}
    for (name, version), (info, targets) in data.items():
        crate = Path(info["manifest_path"]).parent
        repo = info["repository"]
        if name in ("libappindicator", "libappindicator-sys") and version == "0.10.0":
            repo = INDICATOR_SOURCE
        if not info["license"] or not re.fullmatch(r"https?://[^@\s?#]+", repo or ""):
            raise ValueError(f"Review license and upstream metadata for {name}")
        files = sorted(p for p in crate.rglob("*") if p.is_file() and p.suffix != ".rs" and NOTICE.fullmatch(p.name))
        notices = [read_notice(p) for p in files]
        if not notices:
            if name == "libappindicator-sys" and repo == INDICATOR_SOURCE:
                # The workspace root crate contains both license alternatives.
                parent = Path(data["libappindicator", version][0]["manifest_path"]).parent
                notices.extend(read_notice(parent / f"LICENSE-{kind}") for kind in ("APACHE", "MIT"))
            elif name in fallback:
                notices.append(fallback[name])
            elif info["license"] == "Apache-2.0":
                notices.append(apache)
            elif repo in UPSTREAM:
                if repo not in downloaded:
                    suffix, digest = UPSTREAM[repo]
                    url = f"https://raw.githubusercontent.com/{repo.split('github.com/')[1]}/{suffix}"
                    with urlopen(url, timeout=30) as response:
                        content = response.read()
                    if hashlib.sha256(content).hexdigest() != digest:
                        raise ValueError(f"Unexpected license digest for {repo}")
                    downloaded[repo] = content.decode().strip()
                notices.append(downloaded[repo])
                if repo.endswith("/objc2"):
                    notices.append(mit)
            else:
                raise ValueError(f"Missing notices for {name} {version}")
        if info["license"] == "MPL-2.0":
            notices.append(mpl)
        refs = sorted({texts.setdefault(t, len(texts) + 1) for t in notices if t})
        if not refs:
            raise ValueError(f"Empty notices for {name}")
        index += [
            f"{name} {version} ({', '.join(targets)})",
            f"  {info['license']}    " + " ".join(f"[{i}]" for i in refs),
            f"  {repo}",
            f"  https://static.crates.io/crates/{name}/{name}-{version}.crate",
            "",
        ]
    lines = [
        "Alpty — third-party Rust licenses and notices",
        "",
        "This index includes build dependencies for the listed targets.",
        "Each package retains its own license. Numbers refer to texts below.",
        "The source archives linked for each package include the corresponding",
        "source for unmodified MPL-2.0 dependencies, available under MPL-2.0.",
        "",
        *index,
    ]
    for body, number in texts.items():
        lines += ["=" * 76, f"[{number}]", "", body, ""]
    output = "\n".join(lines)
    if any(str(path) in output for path in (APP, Path.home())) or "\x00" in output:
        raise ValueError("Unexpected local path or binary content in licenses")
    OUTPUT.write_text(output, encoding="utf-8", newline="\n")
    print(f"{len(data)} dependencies, {len(texts)} distinct texts")


if __name__ == "__main__":
    main()
