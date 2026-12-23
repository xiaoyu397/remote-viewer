"""Stream a ZIP64 archive on stdout without staging large checkpoints on disk."""
import os
import shutil
import stat
import sys
import time
import zipfile
from contextlib import contextmanager
from pathlib import Path

ROOT, DIRECTORY, NAME, HIDDEN, LINKS = sys.argv[1:]
DIR_FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW


@contextmanager
def open_below(root_fd, parts, flags):
    # Pin each ancestor, including when reopening an allowed file symlink target.
    parent = os.dup(root_fd)
    try:
        for part in parts[:-1]:
            child = os.open(part, DIR_FLAGS, dir_fd=parent)
            os.close(parent)
            parent = child
        fd = os.open(parts[-1], flags | os.O_NOFOLLOW, dir_fd=parent)
        try:
            yield fd
        finally:
            os.close(fd)
    finally:
        os.close(parent)


def visible(parts):
    return HIDDEN == '1' or not any(p.startswith('.') for p in parts)


def add_file(archive, parent, parts, member):
    with open_below(parent, parts, os.O_RDONLY | os.O_NONBLOCK) as fd:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode):
            raise OSError('file changed type')
        timestamp = time.localtime(info.st_mtime)[:6]
        entry = zipfile.ZipInfo(member, timestamp if 1980 <= timestamp[0] <= 2107 else (1980,1,1,0,0,0))
        entry.file_size = info.st_size
        entry.external_attr = (stat.S_IFREG | (info.st_mode & 0o777)) << 16
        with os.fdopen(fd, 'rb', closefd=False) as src, archive.open(entry, 'w') as dst:
            shutil.copyfileobj(src, dst, 1024 * 1024)
            if src.tell() != info.st_size:
                raise OSError('file changed size')


def add_directory(archive, root_fd, folder_fd, relative, member):
    archive.writestr(member + '/', b'')
    with os.scandir(folder_fd) as items:
        for item in items:
            if not visible([item.name]):
                continue
            # Never reinterpret a POSIX filename as a Windows extraction path.
            if '\\' in item.name or ':' in item.name:
                raise ValueError('unsafe archive name')
            child = member + '/' + item.name
            if item.is_dir(follow_symlinks=False):
                with open_below(folder_fd, [item.name], DIR_FLAGS) as sub:
                    add_directory(archive, root_fd, sub, relative / item.name, child)
            elif item.is_file(follow_symlinks=False):
                add_file(archive, folder_fd, [item.name], child)
            elif LINKS == '1' and item.is_symlink():
                # Materialize file links (e.g. model cache blobs), never recurse through links.
                try:
                    target = (Path(ROOT) / relative / item.name).resolve(strict=True)
                    parts = target.relative_to(ROOT).parts
                except (OSError, RuntimeError, ValueError):
                    continue
                if parts and visible(parts) and target.is_file():
                    add_file(archive, root_fd, parts, child)


def main():
    folder = Path(DIRECTORY)
    if (folder.is_absolute() or not folder.parts or '..' in folder.parts or
            not visible(folder.parts) or NAME in ('', '.', '..') or any(c in NAME for c in '/\\:')):
        raise ValueError('invalid folder')
    root_fd = os.open(ROOT, DIR_FLAGS)
    try:
        with open_below(root_fd, folder.parts, DIR_FLAGS) as fd:
            with zipfile.ZipFile(sys.stdout.buffer, 'w', allowZip64=True) as archive:
                add_directory(archive, root_fd, fd, folder, NAME)
    finally:
        os.close(root_fd)


if __name__ == '__main__':
    main()
