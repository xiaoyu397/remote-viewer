"""Read bounded torch.save metadata and tensor windows in an isolated CPU process."""
import hashlib
import json
import math
import os
import pickletools
import re
import stat
import sys
import zipfile
from collections.abc import Mapping
from itertools import islice

MAX_NODES = 10000
MAX_DEPTH = 32
MAX_VALUES = 4096
MAX_DIMENSION = 128
LEGACY_LIMIT = 64 * 1024 * 1024
METADATA_LIMIT = 6 * 1024 * 1024
LIMITS = {"nodes": MAX_NODES, "values": MAX_VALUES, "dimension": MAX_DIMENSION}
REAL_DTYPES = {"bool", "uint8", "int8", "int16", "int32", "int64", "uint16", "uint32",
               "uint64", "float16", "bfloat16", "float32", "float64"}


class PreviewError(Exception):
    def __init__(self, message, status=422):
        super().__init__(message)
        self.status = status


def bounded_text(value, limit=256):
    truncated = len(value) > limit
    value = value[:limit].encode("utf-8", "replace").decode("utf-8")
    return value + "…" if truncated else value


def json_number(value):
    if isinstance(value, bool):
        return value
    if isinstance(value, int):
        return str(value) if abs(value) > 9007199254740991 else value
    if math.isnan(value):
        return "NaN"
    if math.isinf(value):
        return "Infinity" if value > 0 else "-Infinity"
    return value


def scalar_value(value):
    if value is None or type(value) is bool:
        return value
    if type(value) is int:
        if value.bit_length() > 4096:
            return f"(大整数，共 {value.bit_length()} 比特)"
        number = json_number(value)
        return bounded_text(number) if isinstance(number, str) else number
    if type(value) is float:
        return json_number(value)
    if type(value) is str:
        return bounded_text(value)
    if type(value) is bytes:
        return bounded_text(repr(value[:128])) + ("…" if len(value) > 128 else "")
    return None


def key_label(key, index):
    if type(key) is str:
        return bounded_text(key)
    if type(key) is int and key.bit_length() > 4096:
        return f"(整数键，共 {key.bit_length()} 比特)"
    if key is None or type(key) in (bool, int, float):
        return bounded_text(str(key))
    return f"(键 {index})"


def revision(file):
    info = os.fstat(file.fileno())
    if not stat.S_ISREG(info.st_mode):
        raise PreviewError("请选择普通的 PyTorch 检查点文件。", 400)
    value = f"{info.st_dev}:{info.st_ino}:{info.st_size}:{info.st_mtime_ns}:{info.st_ctime_ns}"
    return hashlib.sha256(value.encode("ascii")).hexdigest()


def resource_limits(mapped_bytes=0):
    if sys.platform != "linux":
        return
    import resource
    with open("/proc/self/statm", encoding="ascii") as current:
        virtual_bytes = int(current.read().split()[0]) * os.sysconf("SC_PAGE_SIZE")
    # mmap consumes virtual address space rather than a file-sized RAM copy.
    soft, hard = resource.getrlimit(resource.RLIMIT_AS)
    cap = virtual_bytes + mapped_bytes + 1024 ** 3
    for existing in (soft, hard):
        if existing != resource.RLIM_INFINITY:
            cap = min(cap, existing)
    resource.setrlimit(resource.RLIMIT_AS, (cap, hard))
    soft, hard = resource.getrlimit(resource.RLIMIT_CPU)
    cpu = min(45, hard) if hard != resource.RLIM_INFINITY else 45
    if soft != resource.RLIM_INFINITY:
        cpu = min(cpu, soft)
    resource.setrlimit(resource.RLIMIT_CPU, (cpu, hard))


def checkpoint_format(file, torch, values=False):
    """Reject executable archives before torch.load can dispatch to TorchScript."""
    file.seek(0)
    signature = file.read(4)
    file.seek(0)
    if signature == b"PK\x03\x04":
        with zipfile.ZipFile(file) as archive:
            entries = archive.infolist()
            if len(entries) > 100000:
                raise PreviewError("检查点归档条目过多，超出预览资源限制。", 413)
            names = [item.filename.split("/", 1)[-1] for item in entries]
            if any(name == "constants.pkl" or name == "model.json" or name.startswith("code/")
                   for name in names):
                raise PreviewError("当前仅预览 torch.save 的数据；TorchScript 模型请使用模型查看器。")
            pickle_entries = [item for item, name in zip(entries, names) if name == "data.pkl"]
            if len(pickle_entries) != 1 or "version" not in names:
                raise PreviewError("无法识别该文件的 PyTorch 数据格式。")
            if pickle_entries[0].file_size > LEGACY_LIMIT:
                raise PreviewError("检查点的结构元数据超过 64 MiB，无法在线预览。", 413)
            if values and any(item.compress_type != zipfile.ZIP_STORED for item in entries):
                raise PreviewError("压缩存储的检查点仅支持结构预览，请用 torch.save 重新保存以查看数值。")
            for item, name in zip(entries, names):
                if values and name == "byteorder":
                    if item.file_size > 16 or archive.read(item).decode("ascii") != sys.byteorder:
                        raise PreviewError("不同字节序的检查点仅支持结构预览，请在本机转换后查看数值。")
        file.seek(0)
        return "zip"
    # pickletools inspects instructions without executing a pickle payload.
    try:
        header = file.read(256)
        items = []
        for op, arg, _ in pickletools.genops(header):
            if op.name in {"PROTO", "FRAME"}:
                continue
            if op.name == "STOP":
                break
            if op.name not in {"INT", "BININT", "BININT1", "BININT2", "LONG", "LONG1", "LONG4"}:
                raise ValueError("Not a legacy checkpoint")
            items.append(arg)
        if items != [torch.serialization.MAGIC_NUMBER]:
            raise ValueError("Not a legacy checkpoint")
    except Exception as error:
        raise PreviewError("无法识别该文件的 PyTorch 数据格式。") from error
    finally:
        file.seek(0)
    return "legacy"


def tensor_info(value, torch):
    dtype = str(value.dtype).removeprefix("torch.")
    result = {"shape": [json_number(size) for size in value.shape], "dtype": dtype, "elements": str(value.numel()),
              "previewable": True}
    reason = None
    if value.layout != torch.strided:
        reason = "稀疏张量目前仅支持结构预览。"
    elif value.is_quantized:
        reason = "量化张量目前仅支持结构预览。"
    elif value.device.type == "meta":
        reason = "该张量只保存了形状信息，没有可读取的数值。"
    elif dtype not in REAL_DTYPES:
        reason = "该数据类型目前仅支持结构预览，数值视图支持实数和布尔张量。"
    elif value.ndim > MAX_DEPTH:
        reason = "张量维度超过 32，当前仅显示结构信息。"
    elif any(size > 9007199254740991 for size in value.shape):
        reason = "维度大小超过网页可精确表示的整数范围，当前仅显示结构信息。"
    if reason:
        result.update(previewable=False, reason=reason)
    return result


def tensor_rows(root, torch):
    """Ordinal paths address dict values without splitting or interpreting keys."""
    active = set()
    rows = []
    visits = 0
    budget = 0
    truncated = False

    def walk(value, name, selector, full_name, depth):
        nonlocal visits, budget, truncated
        cost = 512 + len(name) * 6 + len(full_name) * 6 + len(selector) * 24
        if isinstance(value, torch.Tensor):
            cost += len(value.shape) * 48 + 256
        elif type(value) in (str, bytes, int):
            cost += 6 * 257
        if visits >= MAX_NODES or budget + cost > METADATA_LIMIT:
            truncated = True
            return None
        visits += 1
        budget += cost
        node = {"name": name, "path": selector}
        if isinstance(value, torch.Tensor):
            info = tensor_info(value, torch)
            node.update(kind="tensor", **info)
            rows.append({"name": full_name or "(根张量)", "path": selector, **info})
        elif isinstance(value, (Mapping, list, tuple)):
            if id(value) in active:
                node.update(kind="reference", value="循环引用")
                return node
            node.update(kind="dict" if isinstance(value, Mapping) else "list" if isinstance(value, list) else "tuple",
                        children=[], count=len(value))
            if depth >= MAX_DEPTH:
                if value:
                    truncated = True
                    node.update(truncated=True, reason="嵌套层级超过 32，未继续展开。")
                return node
            active.add(id(value))
            try:
                pairs = value.items() if isinstance(value, Mapping) else enumerate(value)
                for index, (key, child) in enumerate(pairs):
                    label = key_label(key, index) if isinstance(value, Mapping) else f"[{index}]"
                    child_name = (full_name + "." if full_name else "") + label if isinstance(value, Mapping) else full_name + label
                    child_node = walk(child, label, selector + [index], bounded_text(child_name, 4096), depth + 1)
                    if child_node is None:
                        node["truncated"] = True
                        break
                    node["children"].append(child_node)
            finally:
                active.remove(id(value))
        elif value is None or type(value) in (bool, int, float, str, bytes):
            node.update(kind="scalar", value=scalar_value(value), dtype=type(value).__name__)
        else:
            node.update(kind="unsupported", value="该对象仅显示类型", dtype=type(value).__name__)
        return node

    tree = walk(root, "(根对象)", [], "", 0)
    return {"tree": tree, "rows": rows, "truncated": truncated, "limits": LIMITS}


def integer(value, label, minimum=0, maximum=None):
    if type(value) is not int or value < minimum or (maximum is not None and value > maximum):
        raise PreviewError(f"{label}无效，请选择有效的整数范围。", 400)
    return value


def select_tensor(root, selector, torch):
    if not isinstance(selector, list) or len(selector) > MAX_DEPTH:
        raise PreviewError("张量路径无效，请重新选择张量。", 400)
    value = root
    name = ""
    for position in selector:
        integer(position, "张量路径", maximum=MAX_NODES)
        if isinstance(value, Mapping):
            if position >= len(value):
                raise PreviewError("张量路径不存在，请重新打开文件。", 400)
            key, value = next(islice(value.items(), position, position + 1))
            label = key_label(key, position)
            name = bounded_text((name + "." if name else "") + label, 4096)
        elif isinstance(value, (list, tuple)) and position < len(value):
            value = value[position]
            name = bounded_text(f"{name}[{position}]", 4096)
        else:
            raise PreviewError("张量路径不存在，请重新打开文件。", 400)
    if not isinstance(value, torch.Tensor):
        raise PreviewError("请选择一个张量以查看数值。", 400)
    return value, name or "(根张量)"


def slice_tensor(value, options, torch):
    info = tensor_info(value, torch)
    if not info["previewable"]:
        raise PreviewError(info["reason"])
    rank = value.ndim
    default_axes = [rank - 2, rank - 1] if rank >= 2 else [None, 0] if rank == 1 else [None, None]
    axes = options.get("axes", default_axes)
    if not isinstance(axes, list) or len(axes) != 2:
        raise PreviewError("请选择行轴和列轴。", 400)
    for axis in axes:
        if axis is not None:
            integer(axis, "张量轴", maximum=rank - 1)
    if axes[0] is not None and axes[0] == axes[1]:
        raise PreviewError("行轴和列轴不能相同。", 400)
    indices = options.get("indices", [0] * rank)
    if not isinstance(indices, list) or len(indices) != rank:
        raise PreviewError("固定维度索引的数量与张量维度不符。", 400)
    for dim, index in enumerate(indices):
        integer(index, "固定维度索引")
        if dim not in axes and index >= max(1, value.shape[dim]):
            raise PreviewError(f"维度 {dim} 的索引越界。", 400)
    starts = [integer(options.get("rowStart", 0), "起始行"), integer(options.get("colStart", 0), "起始列")]
    counts = [integer(options.get("rows", 64), "行数", 1, MAX_DIMENSION),
              integer(options.get("cols", 64), "列数", 1, MAX_DIMENSION)]
    if counts[0] * counts[1] > MAX_VALUES:
        raise PreviewError("单次最多预览 4096 个数值，请减小行数或列数。", 400)
    lengths = [value.shape[axis] if axis is not None else 1 for axis in axes]
    for start, length in zip(starts, lengths):
        if start >= max(1, length):
            raise PreviewError("切片起始位置越界。", 400)
    counts = [min(count, max(0, length - start)) for count, length, start in zip(counts, lengths, starts)]
    if value.numel() == 0 and any(size == 0 and dim not in axes for dim, size in enumerate(value.shape)):
        counts = [0, 0]
    if not counts[0] or not counts[1]:
        matrix = [[] for _ in range(counts[0])]
    else:
        selection = [indices[dim] for dim in range(rank)]
        for axis, start, count in zip(axes, starts, counts):
            if axis is not None:
                selection[axis] = slice(start, start + count)
        window = value[tuple(selection)].detach()
        if axes[0] is not None and axes[1] is not None and axes[0] > axes[1]:
            window = window.transpose(0, 1)
        # Materialize only this bounded window, never copy or reshape the full tensor.
        matrix = window.reshape(counts[0], counts[1]).tolist()
    numbers = [item for row in matrix for item in row]
    finite = [item for item in numbers if isinstance(item, int) or math.isfinite(item)]
    mean = None
    if finite:
        try:
            mean = math.fsum(finite) / len(finite)
        except OverflowError:
            scale = max(abs(item) for item in finite)
            mean = (math.fsum(item / scale for item in finite) / len(finite)) * scale
    stats = {"count": len(numbers), "finite": len(finite), "min": json_number(min(finite)) if finite else None,
             "max": json_number(max(finite)) if finite else None, "mean": json_number(mean) if mean is not None else None,
             "nan": sum(isinstance(item, float) and math.isnan(item) for item in numbers),
             "positiveInfinity": sum(item == math.inf for item in numbers),
             "negativeInfinity": sum(item == -math.inf for item in numbers)}
    return {"shape": info["shape"], "dtype": info["dtype"], "axes": axes, "indices": indices,
            "rowStart": starts[0], "colStart": starts[1], "rows": counts[0], "cols": counts[1],
            "values": [[json_number(item) for item in row] for row in matrix], "stats": stats,
            "heatmap": True}


def inspect(filename, mode="metadata", options=None):
    options = {} if options is None else options
    if mode not in {"metadata", "slice"} or not isinstance(options, dict):
        raise PreviewError("检查点预览请求无效。", 400)
    if mode == "slice" and (not isinstance(options.get("revision"), str) or
                             not re.fullmatch(r"[a-f0-9]{64}", options["revision"])):
        raise PreviewError("文件版本信息无效，请重新打开文件。", 400)
    try:
        import torch
    except ImportError as error:
        raise PreviewError("服务器需要安装 PyTorch。请用 CHECKPOINT_PYTHON 指定已安装 PyTorch 的 Python 环境。", 503) from error
    if tuple(int(n) for n in torch.__version__.split(".")[:2]) < (2, 6):
        raise PreviewError("预览检查点需要 PyTorch 2.6 或更高版本。", 503)
    from torch._subclasses.fake_tensor import FakeTensorMode

    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
    with os.fdopen(os.open(filename, flags), "rb") as file:
        before = revision(file)
        if mode == "slice" and options["revision"] != before:
            raise PreviewError("检查点已发生变化，请重新打开文件。", 409)
        size = os.fstat(file.fileno()).st_size
        if mode == "metadata":
            with FakeTensorMode():
                resource_limits()
                checkpoint_format(file, torch)
                try:
                    obj = torch.load(file, map_location="cpu", weights_only=True)
                except (RuntimeError, NotImplementedError) as error:
                    message = str(error).lower()
                    if any(word in message for word in ("sparse", "quantiz", "data is not allocated")):
                        raise PreviewError("该检查点包含无法仅读取元信息的张量（如稀疏或量化张量）。请导出所需的普通张量后预览。") from error
                    raise
                result = tensor_rows(obj, torch)
        else:
            resource_limits(size)
            format_name = checkpoint_format(file, torch, values=True)
            if format_name == "legacy":
                if size > LEGACY_LIMIT:
                    raise PreviewError("旧格式检查点超过 64 MiB，仅支持结构预览；请用新版 torch.save 重新保存。", 413)
                obj = torch.load(file, map_location="cpu", weights_only=True)
            else:
                # Pin the opened file when torch.load requires a path for mmap.
                source = f"/proc/self/fd/{file.fileno()}" if sys.platform == "linux" else filename
                obj = torch.load(source, map_location="cpu", weights_only=True, mmap=True)
            value, name = select_tensor(obj, options.get("path"), torch)
            result = {"name": name, **slice_tensor(value, options, torch)}
        if before != revision(file):
            raise PreviewError("检查点在读取期间发生变化，请重新打开文件。", 409)
        current = os.stat(filename, follow_symlinks=False)
        opened = os.fstat(file.fileno())
        if (current.st_dev, current.st_ino) != (opened.st_dev, opened.st_ino):
            raise PreviewError("检查点在读取期间已被替换，请重新打开文件。", 409)
        result["revision"] = before
        return result


if __name__ == "__main__":
    try:
        if not 2 <= len(sys.argv) <= 4:
            raise PreviewError("检查点预览参数无效。", 400)
        try:
            options = json.loads(sys.argv[3]) if len(sys.argv) > 3 else {}
        except (ValueError, TypeError) as error:
            raise PreviewError("张量切片参数无效。", 400) from error
        result = inspect(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else "metadata", options)
    except PreviewError as error:
        result = {"error": str(error), "status": error.status}
    except MemoryError:
        result = {"error": "检查点超出预览内存限制，请缩小文件或导出所需张量。", "status": 413}
    except (FileNotFoundError, PermissionError, IsADirectoryError):
        result = {"error": "无法访问该检查点文件。", "status": 400}
    except Exception:
        result = {"error": "无法读取该检查点。支持 torch.save 保存的张量或权重字典；完整模型、自定义对象和损坏的文件可能无法预览。", "status": 422}
    print(json.dumps(result, ensure_ascii=True, allow_nan=False, separators=(",", ":")))
