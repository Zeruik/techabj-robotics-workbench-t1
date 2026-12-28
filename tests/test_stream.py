import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from vekiro_stream import Capture, Timing, validate_routes


class Streams(unittest.TestCase):
    def test_five_routes(self):
        ids = ["back", "left_thigh", "left_shin", "right_thigh", "right_shin"]
        cfg = dict(namespace="t1", imus=ids, imu_topics={"back": "/local/back"})
        validate_routes(cfg)
        for name in ["/tf", "/t1/timing", "/t1/imu/left_shin/data_raw", "/bad//id"]:
            cfg["imu_topics"]["back"] = name
            with self.assertRaises(ValueError):
                validate_routes(cfg)

    def test_overload_and_receive_time(self):
        c = Capture(2)
        for i in range(5):
            c.put("video", i, 100 + i)
        c.put("udp", 7, 22)
        c.put("serial", 8, 21)
        self.assertEqual(list(c.drain()), [("serial", 21, 8), ("udp", 22, 7),
                                          ("video", 103, 3), ("video", 104, 4)])
        self.assertEqual(c.drops["video"], 3)

    def test_counter_wrap_and_independent_clocks(self):
        timing = Timing()
        for name, seq, clock in [("back", 2**32-1, 1), ("left_thigh", 5000, 10),
                                 ("back", 0, 2), ("back", 4, 4), ("back", 0, 0)]:
            item = timing.observe(dict(id=name, seq=seq, t_us=clock), 1790000000123456789)
        self.assertEqual(item["host_ns"], "1790000000123456789")
        self.assertEqual(item["clock_or_order"], 1)
        self.assertEqual(item["missing"], 3)
        self.assertEqual(timing.loss["left_thigh"], 0)
        with self.assertRaises(ValueError):
            timing.observe(dict(id="back", seq=True), 1)
