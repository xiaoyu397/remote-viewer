"""Small real torch.save fixtures shared by API and browser integration tests."""
import os
import pathlib
import shlex
import shutil
import sys
from collections import OrderedDict

import torch


def create(directory):
    root = pathlib.Path(directory)
    root.mkdir(parents=True, exist_ok=True)
    cycle = {}
    cycle["self"] = cycle
    sample = {
        "epoch": 7,
        "matrix": torch.arange(12, dtype=torch.float32).reshape(3, 4),
        "volume": torch.arange(24, dtype=torch.float32).reshape(2, 3, 4),
        "nested": {"weight": torch.tensor([[10., 20.], [30., 40.]]),
                   "items": [5, torch.arange(5)]},
        "a.b": torch.tensor([111]),
        "a": {"b": torch.tensor([222])},
        1: torch.tensor([333]),
        "1": torch.tensor([444]),
        "nonfinite": torch.tensor([[float("nan"), float("inf")],
                                   [float("-inf"), 2.5]]),
        "int64": torch.tensor([[2 ** 60, -(2 ** 60)]], dtype=torch.int64),
        "scalar": torch.tensor(9.25),
        "empty": torch.empty((0, 3)),
        "bool": torch.tensor([[True, False], [False, True]]),
        "complex": torch.tensor([1 + 2j]),
        # Huge logical size with one stored float: preview must never densify it.
        "large_view": torch.tensor(3.).expand(1_000_000, 1_000_000),
        "cycle": cycle,
        "note": '<script>window.__checkpointExecuted=true</script>',
        '<img src=x onerror="window.__checkpointExecuted=true">': torch.tensor([8]),
    }
    torch.save(sample, root / "sample.torch")
    # Some PyTorch versions require real data for sparse invariant checks even
    # in FakeTensorMode. This stays separate so a bounded rejection is testable.
    torch.save(torch.sparse_coo_tensor(torch.tensor([[0], [1]]),
                                       torch.tensor([2.]), (2, 3)), root / "sparse.torch")
    torch.save(torch.arange(5), root / "root.pt")
    torch.save(OrderedDict([("layer.weight", torch.eye(2)), ("layer.bias", torch.zeros(2))]),
               root / "state.pth")
    torch.save(torch.arange(6).reshape(2, 3), root / "legacy.pt",
               _use_new_zipfile_serialization=False)
    torch.save({"epoch": 1, "info": "No tensors"}, root / "scalars.torch")
    torch.save({str(i): i for i in range(10_020)}, root / "many.torch")
    torch.jit.trace(torch.nn.Linear(2, 1), torch.ones(1, 2)).save(str(root / "script.torch"))

    class Unsafe:
        def __reduce__(self):
            return os.system, ("touch " + shlex.quote(str(root / "executed-marker")),)

    torch.save({"unsafe": Unsafe()}, root / "unsafe.torch")
    for filename in ["slow.torch", "changed.torch", ".hidden.torch"]:
        shutil.copyfile(root / "sample.torch", root / filename)
    (root / "broken.torch").write_bytes(b"This is not a checkpoint")
    (root / "normal.txt").write_text("Ordinary preview remains available", encoding="utf-8")
    (root / "folder.torch").mkdir(exist_ok=True)
    shutil.copyfile(root / "root.pt", root.parent / "outside.torch")
    (root / "outside-link.torch").symlink_to(root.parent / "outside.torch")
    return root


if __name__ == "__main__":
    create(sys.argv[1])
