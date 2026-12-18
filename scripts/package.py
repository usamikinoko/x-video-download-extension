#!/usr/bin/env python3
"""把扩展打包到 build/ 并生成 Firefox 的 .xpi 与 Chrome 的 .zip。

只包含运行所需文件：manifest.json + src/**（不含 tests、README、脚本与缓存）。
若目标安装包正被浏览器占用（例如 Firefox 已临时载入旧 xpi），
会改为写入带版本号的新文件（如 build/x-video-downloader-v2.1.0.xpi），不中断其余产物。
"""
import io
import json
import os
import shutil
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BUILD = os.path.join(ROOT, "build")
STAGE = os.path.join(BUILD, "unpacked")
TARGETS = [
    os.path.join(BUILD, "x-video-downloader.xpi"),
    os.path.join(BUILD, "x-video-downloader-chrome.zip"),
]


def collect():
    files = [("manifest.json", os.path.join(ROOT, "manifest.json"))]
    src_root = os.path.join(ROOT, "src")
    for base, dirs, names in os.walk(src_root):
        dirs[:] = sorted(d for d in dirs if not d.startswith("."))
        for name in sorted(names):
            if name.startswith("."):
                continue
            full = os.path.join(base, name)
            rel = os.path.relpath(full, ROOT).replace(os.sep, "/")
            files.append((rel, full))
    return files


def read_version():
    with open(os.path.join(ROOT, "manifest.json"), encoding="utf-8") as fh:
        return json.load(fh).get("version", "0.0.0")


def build_zip(files):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for rel, full in files:
            zf.write(full, rel)
    return buf.getvalue()


def write_target(target, data, version):
    tmp = target + ".tmp"
    with open(tmp, "wb") as fh:
        fh.write(data)
    try:
        os.replace(tmp, target)
        return target
    except OSError as exc:
        # 目标被其他进程占用：退回到带版本号的新文件名，确保产物仍可生成
        try:
            os.remove(tmp)
        except OSError:
            pass
        base, ext = os.path.splitext(target)
        alt = f"{base}-v{version}{ext}"
        with open(alt, "wb") as fh:
            fh.write(data)
        print(f"! {os.path.basename(target)} 被占用（{exc.__class__.__name__}），已写入 {os.path.basename(alt)}")
        return alt


def prune_stale():
    if not os.path.isdir(BUILD):
        return
    for name in os.listdir(BUILD):
        if name.startswith("x-video-downloader-v") and name.endswith(".xpi"):
            try:
                os.remove(os.path.join(BUILD, name))
            except OSError:
                pass


def main():
    os.makedirs(BUILD, exist_ok=True)
    prune_stale()
    if os.path.isdir(STAGE):
        shutil.rmtree(STAGE)
    files = collect()
    for rel, full in files:
        dest = os.path.join(STAGE, *rel.split("/"))
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        shutil.copy2(full, dest)

    version = read_version()
    data = build_zip(files)
    for target in TARGETS:
        final = write_target(target, data, version)
        print(f"{final}  {os.path.getsize(final)} bytes  ({len(files)} files)")
    print(f"unpacked: {STAGE}")


if __name__ == "__main__":
    main()
