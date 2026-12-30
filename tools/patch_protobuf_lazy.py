#!/usr/bin/env python3
"""Lazy protobuf-ts MessageType initialization for locally owned BiliBili gRPC bundles.

protobuf-ts `MessageType` constructors eagerly normalize the field list and allocate the
message prototype plus five reflection helpers (type check, JSON reader/writer, binary
reader/writer). Surge creates a fresh JS context for every script invocation, so a bundle
defining ~590 message types (scripts/bilibili/adblock.response.js) repeats all of that work
on every gRPC request even though only a handful of types are touched.

This tool rewrites the minified base constructor so that it only stores the raw field list,
and materializes `fields`, `messagePrototype` and `ref*` on first access via prototype
getters that cache an own data property (identical values, identical semantics).

Usage:
  python3 tools/patch_protobuf_lazy.py            # patch default bundles (idempotent)
  python3 tools/patch_protobuf_lazy.py --check    # exit 1 if any default bundle is still eager
  python3 tools/patch_protobuf_lazy.py FILE...    # patch specific bundles
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_BUNDLES = [
    "scripts/bilibili/adblock.response.js",
    "scripts/bilibili/adblock.request.js",
    "scripts/bilibili/enhanced.response.js",
    "scripts/bilibili/enhanced.request.js",
]
LAZY_MARKER = "this.__rf=t,"

ID = r"[\w$]+"
EAGER_RE = re.compile(
    (
        r"class (?P<cls>ID)\{constructor\(e,t,(?P<n>ID)\)\{"
        r"this\.defaultCheckDepth=16,this\.typeName=e,this\.fields=t\.map\((?P<norm>ID)\),"
        r"this\.options=null!=(?P=n)\?(?P=n):\{\},(?P<desc>ID)\.value=this,"
        r"this\.messagePrototype=Object\.create\(null,(?P<descs>ID)\),"
        r"this\.refTypeCheck=new (?P<tc>ID)\(this\),this\.refJsonReader=new (?P<jr>ID)\(this\),"
        r"this\.refJsonWriter=new (?P<jw>ID)\(this\),this\.refBinReader=new (?P<br>ID)\(this\),"
        r"this\.refBinWriter=new (?P<bw>ID)\(this\)\}"
    ).replace("ID", ID)
)


def _lazy_getter(name: str, expr: str) -> str:
    return (
        f"get {name}(){{const v={expr};"
        f'Object.defineProperty(this,"{name}",{{value:v,writable:!0,configurable:!0,enumerable:!0}});'
        f"return v}}"
    )


def _build(m: re.Match) -> str:
    g = m.groupdict()
    n = g["n"]
    return (
        f"class {g['cls']}{{constructor(e,t,{n}){{"
        f"this.defaultCheckDepth=16,this.typeName=e,{LAZY_MARKER}this.options=null!={n}?{n}:{{}}}}"
        + _lazy_getter("fields", f"this.__rf.map({g['norm']})")
        + _lazy_getter("messagePrototype", f"({g['desc']}.value=this,Object.create(null,{g['descs']}))")
        + _lazy_getter("refTypeCheck", f"new {g['tc']}(this)")
        + _lazy_getter("refJsonReader", f"new {g['jr']}(this)")
        + _lazy_getter("refJsonWriter", f"new {g['jw']}(this)")
        + _lazy_getter("refBinReader", f"new {g['br']}(this)")
        + _lazy_getter("refBinWriter", f"new {g['bw']}(this)")
    )


def status(src: str) -> str:
    if LAZY_MARKER in src and not EAGER_RE.search(src):
        return "lazy"
    count = len(EAGER_RE.findall(src))
    return "eager" if count == 1 else f"unknown({count} matches)"


def main(argv: list[str]) -> int:
    check = "--check" in argv
    files = [a for a in argv if not a.startswith("--")] or DEFAULT_BUNDLES
    rc = 0
    for rel in files:
        path = (REPO_ROOT / rel) if not Path(rel).is_absolute() else Path(rel)
        src = path.read_text(encoding="utf-8")
        st = status(src)
        if check:
            print(f"{rel}: {st}")
            rc |= st != "lazy"
            continue
        if st == "lazy":
            print(f"{rel}: already lazy")
            continue
        if st != "eager":
            print(f"{rel}: cannot patch, {st}", file=sys.stderr)
            rc = 1
            continue
        out = EAGER_RE.sub(_build, src, count=1)
        path.write_text(out, encoding="utf-8")
        print(f"{rel}: patched ({len(src)} -> {len(out)} bytes)")
    return rc


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
