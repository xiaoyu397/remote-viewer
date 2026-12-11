"""Bounded, pickle-free NumPy ZIP/NPY preview using only the Python standard library."""
import ast
import hashlib
import json
import math
import os
import re
import struct
import sys
import zipfile

LIMITS = {"nodes": 10000, "dimension": 128, "values": 4096}
MAX_MEMBER = 256 * 1024 * 1024
SAFE_INT = (1 << 53) - 1

class PreviewError(Exception):
    def __init__(self, message, status=422):
        super().__init__(message)
        self.status = status

def integer(value, maximum=SAFE_INT, minimum=0):
    if type(value) is not int or not minimum <= value <= maximum:
        raise PreviewError("无效的切片索引或范围。", 400)
    return value

def revision(f):
    s = os.fstat(f.fileno())
    return hashlib.sha256(f"{s.st_dev}:{s.st_ino}:{s.st_size}:{s.st_mtime_ns}:{s.st_ctime_ns}".encode()).hexdigest()

def exact(f, count):
    data = f.read(count)
    if len(data) != count:
        raise PreviewError("NPY 文件被截断。")
    return data

def header(f, member):
    if exact(f, 6) != b'\x93NUMPY':
        raise PreviewError("不是有效的 NPY 文件。")
    version = tuple(exact(f, 2))
    if version not in ((1,0),(2,0),(3,0)):
        raise PreviewError("不支持的 NPY 版本。")
    length = int.from_bytes(exact(f, 2 if version[0] == 1 else 4), "little")
    if not 0 < length <= 65536:
        raise PreviewError("NPY 文件头超过预览限制。", 413)
    h = ast.literal_eval(exact(f, length).decode("utf-8" if version[0] == 3 else "latin-1").strip())
    if type(h) is not dict or set(h) != {"descr","fortran_order","shape"}:
        raise PreviewError("无效的 NPY 文件头。")
    shape, order, dtype = h["shape"], h["fortran_order"], h["descr"]
    if type(shape) is not tuple or len(shape) > 32 or type(order) is not bool:
        raise PreviewError("不支持的数组维度或存储顺序。")
    for dim in shape:
        integer(dim)
    count = math.prod(shape)
    label = str(dtype)[:512]
    match = re.fullmatch(r"([<>=|])([biuf])([1248])", dtype) if isinstance(dtype,str) else None
    codes = {"b1":"?", "i1":"b", "i2":"h", "i4":"i", "i8":"q", "u1":"B", "u2":"H", "u4":"I", "u8":"Q", "f2":"e", "f4":"f", "f8":"d"}
    fmt = None
    offset = f.tell()
    if match:
        endian, kind, size = match.groups()
        code = codes.get(kind+size)
        if code:
            if endian == '|' and size != '1':
                raise PreviewError("无效的 dtype 字节序。")
            fmt = struct.Struct(("<" if endian == "|" else endian) + code)
            if offset + count * fmt.size != member.file_size:
                raise PreviewError("NPY 数据大小与文件头不匹配。")
    previewable = fmt is not None and member.file_size <= MAX_MEMBER
    reason = "" if previewable else ("单个数组超过 256 MiB，仅支持元信息。" if member.file_size > MAX_MEMBER else "此 dtype 仅支持元信息；不会反序列化 object/pickle。")
    return {"shape":list(shape),"dtype":label,"elements":str(count),"previewable":previewable,"reason":reason}, fmt, order, offset

def value_json(v):
    if isinstance(v,bool):
        return v
    if isinstance(v,int):
        return v if abs(v) <= SAFE_INT else str(v)
    if math.isnan(v):
        return "NaN"
    if math.isinf(v):
        return "Infinity" if v > 0 else "-Infinity"
    return v

def slice_values(f, member, options):
    info, fmt, order, offset = header(f,member)
    if not info["previewable"]:
        raise PreviewError(info["reason"])
    shape = info["shape"]
    rank = len(shape)
    axes = options.get("axes", [rank-2,rank-1] if rank >= 2 else [None,0] if rank == 1 else [None,None])
    if not isinstance(axes,list) or len(axes) != 2:
        raise PreviewError("无效的显示轴。",400)
    for axis in axes:
        if axis is not None:
            integer(axis, rank-1)
    if axes[0] is not None and axes[0] == axes[1]:
        raise PreviewError("显示轴不能相同。",400)
    indices = options.get("indices",[0]*rank)
    if not isinstance(indices,list) or len(indices) != rank:
        raise PreviewError("无效的固定维度索引。",400)
    for i,v in enumerate(indices):
        integer(v)
        if i not in axes and v >= max(1,shape[i]):
            raise PreviewError("固定维度索引越界。",400)
    starts = [integer(options.get("rowStart",0)),integer(options.get("colStart",0))]
    counts = [integer(options.get("rows",64),128,1),integer(options.get("cols",64),128,1)]
    if math.prod(counts) > LIMITS["values"]:
        raise PreviewError("最多读取 4096 个值。",400)
    lengths = [1 if a is None else shape[a] for a in axes]
    if any(s >= max(1,n) for s,n in zip(starts,lengths)):
        raise PreviewError("切片起点越界。",400)
    counts = [min(c,max(0,n-s)) for c,n,s in zip(counts,lengths,starts)]
    if 0 in shape and any(n == 0 and i not in axes for i,n in enumerate(shape)):
        counts = [0,0]
    strides = [0]*rank
    stride = 1
    for i in (range(rank) if order else reversed(range(rank))):
        strides[i] = stride
        stride *= shape[i]
    matrix = [[None]*counts[1] for _ in range(counts[0])]
    positions = []
    for r in range(counts[0]):
        for c in range(counts[1]):
            coords = list(indices)
            for axis,start,delta in zip(axes,starts,(r,c)):
                if axis is not None:
                    coords[axis] = start+delta
            pos = offset + sum(x*s for x,s in zip(coords,strides))*fmt.size
            positions.append((pos,r,c))
    # Forward-only access avoids repeated decompression of a compressed member.
    for pos,r,c in sorted(positions):
        f.seek(pos)
        matrix[r][c] = fmt.unpack(exact(f,fmt.size))[0]
    numbers = [v for row in matrix for v in row]
    finite = [v for v in numbers if math.isfinite(v)]
    mean = None
    if finite:
        try:
            mean = math.fsum(finite)/len(finite)
        except OverflowError:
            scale = max(abs(v) for v in finite)
            mean = math.fsum(v/scale for v in finite)/len(finite)*scale
    stats = {"count":len(numbers),"finite":len(finite),"min":value_json(min(finite)) if finite else None,
             "max":value_json(max(finite)) if finite else None,"mean":value_json(mean) if mean is not None else None,
             "nan":sum(math.isnan(v) for v in numbers),"positiveInfinity":sum(v == math.inf for v in numbers),
             "negativeInfinity":sum(v == -math.inf for v in numbers)}
    return {**info,"axes":axes,"indices":indices,"rowStart":starts[0],"colStart":starts[1],
            "rows":counts[0],"cols":counts[1],"values":[[value_json(v) for v in row] for row in matrix],
            "stats":stats,"heatmap":True}

def inspect(filename,mode,options):
    if mode not in ("metadata","slice") or not isinstance(options,dict):
        raise PreviewError("无效的 NPZ 请求。",400)
    with os.fdopen(os.open(filename,os.O_RDONLY|getattr(os,"O_NOFOLLOW",0)),"rb") as raw:
        before = revision(raw)
        if mode == "slice" and options.get("revision") != before:
            raise PreviewError("文件已发生变化，请重新读取。",409)
        with zipfile.ZipFile(raw) as archive:
            entries = archive.infolist()
            members = [m for m in entries if not m.is_dir() and m.filename.lower().endswith(".npy")]
            truncated = len(members) > LIMITS["nodes"]-1
            members = members[:LIMITS["nodes"]-1]
            if mode == "metadata":
                rows, children = [], []
                for i,m in enumerate(members):
                    name = m.filename[:-4][:512]
                    try:
                        with archive.open(m) as f:
                            info,_,_,_ = header(f,m)
                        row = {"name":name,"path":[i],**info}
                        rows.append(row)
                        children.append({"kind":"tensor",**row})
                    except (PreviewError,ValueError,SyntaxError,TypeError,RuntimeError,NotImplementedError,RecursionError,zipfile.BadZipFile,OSError) as exc:
                        children.append({"kind":"unsupported","name":name,"path":[i],"reason":str(exc)[:256]})
                result = {"tree":{"kind":"dict","name":"NPZ","path":[],"children":children,"truncated":truncated},
                          "rows":rows,"limits":LIMITS,"truncated":truncated}
            else:
                selector = options.get("path")
                if not isinstance(selector,list) or len(selector)!=1:
                    raise PreviewError("无效的数组选择。",400)
                index = integer(selector[0],len(members)-1)
                member = members[index]
                with archive.open(member) as f:
                    result = slice_values(f,member,options)
                result["name"] = member.filename[:-4][:512]
        current = os.stat(filename,follow_symlinks=False)
        opened = os.fstat(raw.fileno())
        if revision(raw)!=before or (current.st_dev,current.st_ino)!=(opened.st_dev,opened.st_ino):
            raise PreviewError("文件在读取期间发生变化，请重新读取。",409)
        result["revision"] = before
        return result

if __name__ == "__main__":
    try:
        # Limit memory used by malicious archive directory or header structures on POSIX.
        try:
            import resource
            resource.setrlimit(resource.RLIMIT_AS,(768*1024*1024,768*1024*1024))
        except (ImportError,ValueError,OSError,AttributeError):
            pass
        result = inspect(sys.argv[1],sys.argv[2],json.loads(sys.argv[3]))
    except PreviewError as exc:
        result = {"error":str(exc),"status":exc.status}
    except (OSError,ValueError,TypeError,SyntaxError,RuntimeError,MemoryError,RecursionError,NotImplementedError,zipfile.BadZipFile) as exc:
        result = {"error":"无法读取 NPZ 文件或超出资源限制。","status":422}
    print(json.dumps(result,ensure_ascii=False,allow_nan=False))
