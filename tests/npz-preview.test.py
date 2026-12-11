import importlib.util
import os
from pathlib import Path
import struct
import tempfile
import unittest
import zipfile

spec = importlib.util.spec_from_file_location("inspect_npz", Path(__file__).resolve().parents[1]/"inspect_npz.py")
npz = importlib.util.module_from_spec(spec)
spec.loader.exec_module(npz)

def npy(dtype, shape, values, order=False):
    header = repr({"descr":dtype,"fortran_order":order,"shape":shape}).encode("ascii")+b"\n"
    return b"\x93NUMPY\x01\x00"+struct.pack("<H",len(header))+header+values

class NPZTest(unittest.TestCase):
    def test_metadata_and_slices(self):
        with tempfile.TemporaryDirectory() as d:
            filename = os.path.join(d,"test.npz")
            with zipfile.ZipFile(filename,"w",compression=zipfile.ZIP_DEFLATED) as archive:
                archive.writestr("c.npy",npy(">i4",(2,3),struct.pack(">6i",1,2,3,4,5,6)))
                archive.writestr("f.npy",npy("<i4",(2,3),struct.pack("<6i",1,4,2,5,3,6),True))
                archive.writestr("object.npy",npy("|O",(1,),b"not a pickle"))
                archive.writestr("scalar.npy",npy("<u8",(),struct.pack("<Q",2**64-1)))
                archive.writestr("empty.npy",npy("<f4",(0,3),b""))
            data = npz.inspect(filename,"metadata",{})
            self.assertEqual([r["name"] for r in data["rows"]],["c","f","object","scalar","empty"])
            self.assertFalse(data["rows"][2]["previewable"])
            for index in (0,1):
                result=npz.inspect(filename,"slice",{"path":[index],"revision":data["revision"],"axes":[1,0],"indices":[0,0],"rows":3,"cols":2})
                self.assertEqual(result["values"],[[1,4],[2,5],[3,6]])
            with self.assertRaises(npz.PreviewError):
                npz.inspect(filename,"slice",{"path":[2],"revision":data["revision"]})
            self.assertEqual(npz.inspect(filename,"slice",{"path":[3],"revision":data["revision"]})["values"],[[str(2**64-1)]])
            self.assertEqual(npz.inspect(filename,"slice",{"path":[4],"revision":data["revision"]})["values"],[])
            with self.assertRaises(npz.PreviewError) as caught:
                npz.inspect(filename,"slice",{"path":[0],"revision":"stale"})
            self.assertEqual(caught.exception.status,409)

if __name__ == "__main__":
    unittest.main()
