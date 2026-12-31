#!/usr/bin/env python3
"""Full lazy protobuf-ts MessageType initialization for locally owned bundles.

protobuf-ts bundles emit up to ~590 anonymous `new class extends MessageType { ... }`
definitions at top level. Because Surge creates a fresh JS context for every script
invocation, evaluating a bundle like `scripts/bilibili/adblock.response.js` (1.1 MB)
repeatedly constructs ~590 classes, prototypes, field descriptor arrays, and reflection
helpers on every single request even though only a handful of types are touched.

This tool applies two semantics-preserving, idempotent rewrites:
  1. Lazy `MessageType` base constructor: stores raw field list (`this.__rf = t`) and
     materializes `fields`, `messagePrototype`, and `ref*` on first access.
  2. Lazy `MessageType` class deferral (`class __LMT`): wraps every standard (non-WKT)
     `new class extends <Base>{...}` expression in `new __LMT(()=>new class extends <Base>{...})`
     so V8/JSC skips compiling and instantiating unused MessageType subclasses entirely
     until first access. Well-known types (`google.protobuf.*` with custom helpers like
     `Any.pack` or `Timestamp.now`) are left untouched.

Usage:
  python3 tools/patch_protobuf_lazy.py            # patch default bundles (idempotent)
  python3 tools/patch_protobuf_lazy.py --check    # exit 1 if any default bundle is not fully lazy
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
    "scripts/dualsubs/translate.response.js",
    "scripts/dualsubs/spotify.response.js",
    "scripts/dualsubs/external.lyrics.response.js",
]
LAZY_MARKER = "this.__rf=t,"
LMT_MARKER = "class __LMT{"
UTF8_SHIM_MARKER = "/*__JSC_UTF8_SHIM__*/"

UTF8_SHIM = (
    UTF8_SHIM_MARKER
    + 'if("function"!=typeof TextDecoder)globalThis.TextDecoder=class{decode(e){if(!e||!e.length)return"";'
    + "const t=e instanceof Uint8Array?e:new Uint8Array(e.buffer||e,e.byteOffset||0,e.byteLength||e.length||0);"
    + 'let n="";for(let e=0;e<t.length;e++){const i=t[e];n+="%"+(i<16?"0":"")+i.toString(16)}return decodeURIComponent(n)}};'
    + 'if("function"!=typeof TextEncoder)globalThis.TextEncoder=class{encode(e){const t=encodeURIComponent(String(null==e?"":e)),n=[];'
    + "for(let e=0;e<t.length;e++)37===t.charCodeAt(e)&&e+2<t.length?(n.push(parseInt(t.slice(e+1,e+3),16)),e+=2):n.push(t.charCodeAt(e));"
    + "return new Uint8Array(n)}};"
)

LMT_CLASS = (
    UTF8_SHIM
    + "class __LMT{"
    "constructor(f){this._f=f,this._i=void 0}"
    "_(){return this._i||(this._i=this._f())}"
    "get defaultCheckDepth(){return this._().defaultCheckDepth}"
    "get typeName(){return this._().typeName}"
    "get fields(){return this._().fields}"
    "get options(){return this._().options}"
    "get messagePrototype(){return this._().messagePrototype}"
    "get refTypeCheck(){return this._().refTypeCheck}"
    "get refJsonReader(){return this._().refJsonReader}"
    "get refJsonWriter(){return this._().refJsonWriter}"
    "get refBinReader(){return this._().refBinReader}"
    "get refBinWriter(){return this._().refBinWriter}"
    "create(e){return this._().create(e)}"
    "clone(e){return this._().clone(e)}"
    "equals(e,t){return this._().equals(e,t)}"
    "is(e,t){return this._().is(e,t)}"
    "isAssignable(e,t){return this._().isAssignable(e,t)}"
    "mergePartial(e,t){return this._().mergePartial(e,t)}"
    "fromBinary(e,t){return this._().fromBinary(e,t)}"
    "toBinary(e,t){return this._().toBinary(e,t)}"
    "fromJson(e,t){return this._().fromJson(e,t)}"
    "fromJsonString(e,t){return this._().fromJsonString(e,t)}"
    "toJson(e,t){return this._().toJson(e,t)}"
    "toJsonString(e,t){return this._().toJsonString(e,t)}"
    "internalJsonRead(e,t,n){return this._().internalJsonRead(e,t,n)}"
    "internalJsonWrite(e,t){return this._().internalJsonWrite(e,t)}"
    "internalBinaryRead(e,t,n,i){return this._().internalBinaryRead(e,t,n,i)}"
    "internalBinaryWrite(e,t,n){return this._().internalBinaryWrite(e,t,n)}"
    "}"
)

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
LAZY_BASE_RE = re.compile(
    (
        r"class (?P<cls>ID)\{constructor\(e,t,(?P<n>ID)\)\{"
        r"this\.defaultCheckDepth=16,this\.typeName=e,this\.__rf=t,"
    ).replace("ID", ID)
)
WKT_SUPER_RE = re.compile(r'super\("google\.protobuf\.[^"]+"')


def _lazy_getter(name: str, expr: str) -> str:
    return (
        f"get {name}(){{const v={expr};"
        f'Object.defineProperty(this,"{name}",{{value:v,writable:!0,configurable:!0,enumerable:!0}});'
        f"return v}}"
    )


def _build_lazy_base(m: re.Match) -> str:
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


def _scan_braced_block(src: str, open_idx: int) -> int:
    """Return index immediately after the matching `}` for `{` at `open_idx`."""
    n = len(src)
    i = open_idx
    depth = 0
    # Stack of template-expression brace depths so `${...}` inside backticks nests cleanly.
    tmpl_brace_stack: list[int] = []
    while i < n:
        c = src[i]
        if c == "{":
            depth += 1
            i += 1
        elif c == "}":
            depth -= 1
            i += 1
            if tmpl_brace_stack and depth == tmpl_brace_stack[-1]:
                tmpl_brace_stack.pop()
                # Resume scanning the enclosing template literal
                while i < n:
                    tc = src[i]
                    if tc == "\\":
                        i += 2
                        continue
                    if tc == "`":
                        i += 1
                        break
                    if tc == "$" and i + 1 < n and src[i + 1] == "{":
                        tmpl_brace_stack.append(depth)
                        depth += 1
                        i += 2
                        break
                    i += 1
            elif depth == 0:
                return i
        elif c in ("'", '"'):
            q = c
            i += 1
            while i < n:
                sc = src[i]
                if sc == "\\":
                    i += 2
                    continue
                if sc == q:
                    i += 1
                    break
                i += 1
        elif c == "`":
            i += 1
            while i < n:
                tc = src[i]
                if tc == "\\":
                    i += 2
                    continue
                if tc == "`":
                    i += 1
                    break
                if tc == "$" and i + 1 < n and src[i + 1] == "{":
                    tmpl_brace_stack.append(depth)
                    depth += 1
                    i += 2
                    break
                i += 1
        elif c == "/" and i + 1 < n and src[i + 1] == "/":
            nl = src.find("\n", i + 2)
            i = n if nl == -1 else nl + 1
        elif c == "/" and i + 1 < n and src[i + 1] == "*":
            end = src.find("*/", i + 2)
            i = n if end == -1 else end + 2
        else:
            i += 1
    raise ValueError(f"Unmatched '{{' starting at offset {open_idx}")


def _find_unwrapped_subclasses(src: str, base_cls: str) -> list[tuple[int, int]]:
    """Find spans of unwrapped non-WKT `new class extends <base_cls>{...}` expressions."""
    pat = re.compile(rf"new class extends {re.escape(base_cls)}\{{")
    spans: list[tuple[int, int]] = []
    pos = 0
    while True:
        m = pat.search(src, pos)
        if not m:
            break
        start = m.start()
        end = _scan_braced_block(src, m.end() - 1)
        pos = end
        # Already wrapped by `new __LMT(()=>`
        prefix = src[max(0, start - 16) : start]
        if prefix.endswith("new __LMT(()=>"):
            continue
        body = src[start:end]
        # Preserve well-known types (e.g., google.protobuf.Any / Timestamp) with custom methods
        if WKT_SUPER_RE.search(body[:160]):
            continue
        spans.append((start, end))
    return spans


def _detect_base_cls(src: str) -> str | None:
    m = LAZY_BASE_RE.search(src) or EAGER_RE.search(src)
    return m.group("cls") if m else None


def patch_source(src: str) -> tuple[str, int]:
    """Apply both lazy base constructor and __LMT class deferral. Returns (new_src, wrapped_count)."""
    out = src
    if EAGER_RE.search(out):
        out = EAGER_RE.sub(_build_lazy_base, out, count=1)

    m_base = LAZY_BASE_RE.search(out)
    if not m_base:
        raise ValueError("Cannot locate protobuf-ts MessageType base class")
    base_cls = m_base.group("cls")

    if LMT_MARKER not in out:
        idx = m_base.start()
        out = out[:idx] + LMT_CLASS + out[idx:]
    elif UTF8_SHIM_MARKER not in out:
        idx = out.index(LMT_MARKER)
        out = out[:idx] + UTF8_SHIM + out[idx:]

    spans = _find_unwrapped_subclasses(out, base_cls)
    if spans:
        parts: list[str] = []
        last = 0
        for a, b in spans:
            parts.append(out[last:a])
            parts.append("new __LMT(()=>")
            parts.append(out[a:b])
            parts.append(")")
            last = b
        parts.append(out[last:])
        out = "".join(parts)

    return out, len(spans)


def status(src: str) -> str:
    if EAGER_RE.search(src):
        return "eager-base"
    base_cls = _detect_base_cls(src)
    if not base_cls:
        return "unknown(no MessageType base)"
    if LAZY_MARKER not in src:
        return "eager-base"
    if LMT_MARKER not in src:
        return "eager-subclasses"
    if UTF8_SHIM_MARKER not in src:
        return "missing-utf8-shim"
    remaining = len(_find_unwrapped_subclasses(src, base_cls))
    return "lazy" if remaining == 0 else f"eager-subclasses({remaining} unwrapped)"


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
        try:
            out, wrapped = patch_source(src)
        except ValueError as exc:
            print(f"{rel}: cannot patch ({exc})", file=sys.stderr)
            rc = 1
            continue
        path.write_text(out, encoding="utf-8")
        print(f"{rel}: patched ({len(src)} -> {len(out)} bytes, wrapped {wrapped} MessageType subclasses)")
    return rc


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
