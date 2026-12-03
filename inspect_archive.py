"""Bounded, read-only archive inspection. Nothing is extracted to the filesystem."""
import hashlib
import json
import os
import re
import stat
import sys
import tarfile
import zipfile

MAX_ENTRIES = 10000
TEXT_LIMIT = 2 * 1024 * 1024
MEMBER_LIMIT = 32 * 1024 * 1024
LIST_LIMIT = 8 * 1024 * 1024
LIMITS = {"entries": MAX_ENTRIES, "text": TEXT_LIMIT, "member": MEMBER_LIMIT}


class ArchiveError(Exception):
    def __init__(self, message, status=422):
        super().__init__(message)
        self.status = status


def resource_limits():
    try:
        import resource
    except ImportError:
        return
    for kind, value in ((resource.RLIMIT_AS, 512 * 1024 * 1024), (resource.RLIMIT_CPU, 20)):
        try:
            _, hard = resource.getrlimit(kind)
            bound = value if hard == resource.RLIM_INFINITY else min(value, hard)
            resource.setrlimit(kind, (bound, bound))
        except (OSError, ValueError):
            pass


def revision(file):
    info = os.fstat(file.fileno())
    if not stat.S_ISREG(info.st_mode):
        raise ArchiveError("请选择普通压缩包文件。")
    value = f"{info.st_dev}:{info.st_ino}:{info.st_size}:{info.st_mtime_ns}:{info.st_ctime_ns}"
    return hashlib.sha256(value.encode("ascii")).hexdigest()


def member_name(raw):
    # Normalization is only for display/navigation. Reading always uses the
    # original ZipInfo/TarInfo object, never a name joined to a filesystem path.
    # TAR permits filenames that decode with surrogateescape. Keep display and
    # download names valid Unicode while reading via the original TarInfo.
    name = raw.encode("utf-8", "replace").decode("utf-8").replace("\\", "/")
    if len(name) > 4096:
        return name[:4096] + "…", "包内路径过长"
    if any(ord(char) < 32 or ord(char) == 127 for char in name):
        return name, "包内路径包含控制字符"
    parts = name.split("/")
    if name.startswith("/") or re.match(r"^[A-Za-z]:", name) or ".." in parts:
        return name, "不允许读取绝对路径或包含 .. 的包内路径"
    return "/".join(part for part in parts if part and part != "."), None


def describe(info, index, is_zip):
    raw = info.orig_filename if is_zip else info.name
    name, blocked = member_name(raw)
    directory = info.is_dir() if is_zip else info.isdir()
    if not name and directory:
        return None  # A TAR root entry such as './' has no row of its own.
    if not name:
        name, blocked = raw or "(空名称)", "包内文件路径为空"
    if is_zip:
        kind = stat.S_IFMT(info.external_attr >> 16)
        directory = directory or kind == stat.S_IFDIR
        if kind == stat.S_IFLNK:
            blocked = blocked or "不预览包内符号链接"
        elif kind not in (0, stat.S_IFREG, stat.S_IFDIR):
            blocked = blocked or "不预览包内特殊文件"
        if info.flag_bits & 1:
            blocked = blocked or "加密条目需要先在本地解密"
        methods = {zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED, zipfile.ZIP_BZIP2, zipfile.ZIP_LZMA}
        if info.compress_type not in methods:
            blocked = blocked or "暂不支持此 ZIP 压缩方法"
        size, compressed = info.file_size, info.compress_size
    else:
        if info.issym() or info.islnk():
            blocked = blocked or "不预览包内符号链接或硬链接"
        elif not info.isfile() and not directory:
            blocked = blocked or "不预览包内特殊文件"
        size, compressed = info.size, None
    if size < 0:
        blocked = blocked or "条目大小无效"
    return {"id": index, "name": name, "directory": directory, "size": max(0, size),
            "compressedSize": compressed, "blocked": blocked}


def format_name(filename):
    name = filename.lower()
    if name.endswith(".zip"):
        return "ZIP"
    for suffixes, label in (((".tar.gz", ".tgz"), "TAR.GZ"),
                            ((".tar.bz2", ".tbz2"), "TAR.BZ2"),
                            ((".tar.xz", ".txz"), "TAR.XZ"), ((".tar",), "TAR")):
        if name.endswith(suffixes):
            return label
    raise ArchiveError("支持 ZIP、TAR、TAR.GZ、TAR.BZ2 和 TAR.XZ 压缩包。", 400)


def read_bytes(archive, info, entry, mode, is_zip):
    if entry is None or entry["directory"]:
        raise ArchiveError("请选择包内普通文件。", 400)
    if entry["blocked"]:
        raise ArchiveError(entry["blocked"], 403)
    limit = TEXT_LIMIT if mode == "text" else MEMBER_LIMIT
    if mode == "file" and entry["size"] > limit:
        raise ArchiveError("单个包内文件超过 32 MiB，请下载原压缩包后查看。", 413)
    source = archive.open(info, "r") if is_zip else archive.extractfile(info)
    if source is None:
        raise ArchiveError("无法读取该包内文件。")
    chunks, length = [], 0
    with source:
        while length <= limit:
            block = source.read(min(65536, limit + 1 - length))
            if not block:
                break
            chunks.append(block)
            length += len(block)
    if length < min(entry["size"], limit):
        raise ArchiveError("条目数据不完整，压缩包可能已损坏。")
    if mode == "file" and length > limit:
        raise ArchiveError("单个包内文件超过 32 MiB，请下载原压缩包后查看。", 413)
    truncated = length > limit or entry["size"] > limit
    body = b"".join(chunks)[:limit]
    if mode == "file" and len(body) != entry["size"]:
        raise ArchiveError("条目数据长度不匹配，压缩包可能已损坏。")
    return {"name": entry["name"], "size": len(body), "originalSize": entry["size"],
            "truncated": truncated}, body


def inspect(filename, action, index=None, expected=None, mode="file"):
    label = format_name(filename)
    is_zip = label == "ZIP"
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
    with os.fdopen(os.open(filename, flags), "rb") as file:
        before = revision(file)
        if action == "read" and expected != before:
            raise ArchiveError("压缩包已发生变化，请重新打开压缩包。", 409)
        opener = zipfile.ZipFile(file, mode="r") if is_zip else tarfile.open(fileobj=file, mode="r|*")
        with opener as archive:
            members = archive.infolist() if is_zip else archive
            entries, output_size, truncated = [], 0, False
            result, body = None, b""
            for number, info in enumerate(members):
                if number >= MAX_ENTRIES:
                    truncated = True
                    break
                entry = describe(info, number, is_zip)
                if action == "read":
                    if number == index:
                        result, body = read_bytes(archive, info, entry, mode, is_zip)
                        break
                elif entry is not None:
                    row_size = len(json.dumps(entry, ensure_ascii=True).encode("ascii"))
                    if output_size + row_size > LIST_LIMIT:
                        truncated = True
                        break
                    entries.append(entry)
                    output_size += row_size
                if not is_zip:
                    # Older Python versions cache every visited TarInfo even in
                    # streaming mode; retain only the item currently being read.
                    archive.members.clear()
            if action == "read" and result is None:
                raise ArchiveError("包内文件不存在或未包含在预览列表中。", 404)
            if action == "list":
                result = {"format": label, "revision": before, "entries": entries,
                          "truncated": truncated, "limits": LIMITS}
        if revision(file) != before:
            raise ArchiveError("读取期间压缩包发生变化，请重新打开。", 409)
        return result, body


def main():
    resource_limits()
    try:
        filename, action = sys.argv[1:3]
        if action == "list" and len(sys.argv) == 3:
            result, body = inspect(filename, action)
        elif action == "read" and len(sys.argv) == 6:
            index, expected, mode = sys.argv[3:6]
            if not index.isdecimal() or not 0 <= int(index) < MAX_ENTRIES or mode not in ("text", "file"):
                raise ArchiveError("包内文件请求无效。", 400)
            result, body = inspect(filename, action, int(index), expected, mode)
        else:
            raise ArchiveError("压缩包请求无效。", 400)
    except ArchiveError as error:
        result, body = {"error": str(error), "status": error.status}, b""
    except MemoryError:
        result, body = {"error": "压缩包超出预览内存限制，请下载后查看。", "status": 503}, b""
    except (zipfile.BadZipFile, tarfile.TarError, EOFError, OSError, ValueError, RuntimeError, NotImplementedError):
        result, body = {"error": "无法读取压缩包：文件可能损坏、已加密或使用了不支持的压缩方法。", "status": 422}, b""
    # The payload is sent only after reading and revision checks succeed.
    header = json.dumps(result, ensure_ascii=True, separators=(",", ":")).encode("ascii")
    sys.stdout.buffer.write(header + b"\n")
    sys.stdout.buffer.write(body)


if __name__ == "__main__":
    main()
