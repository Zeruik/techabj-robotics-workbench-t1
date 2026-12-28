"""Bounded acquisition queues. Host timestamps are taken before queueing.

A fresh frame wins for slow camera preview. Serial, UDP, and GPS have separate
queues so a stalled video decoder cannot consume the sensor buffer.
"""
import collections
import queue
import threading
import time
import re


def validate_routes(cfg):
    routes = cfg.get("imu_topics", {})
    if not isinstance(routes, dict) or set(routes) - set(cfg["imus"]):
        raise ValueError("Invalid IMU routing")
    reserved = {"/tf", "/tf_static", "/clock", "/robot_description", "/joint_states"}
    prefix = "/" + cfg["namespace"] + "/"
    reserved |= {prefix + x for x in ["terrain", "camera/image_raw/compressed", "gps/fix", "timing"]}
    for key in cfg["imus"]:
        reserved.add(prefix + "imu/" + key + "/mag")
    for key in cfg["imus"]:
        name = routes.get(key, prefix + "imu/" + key + "/data_raw")
        if (not isinstance(name, str) or len(name) > 180 or "__" in name
                or not re.fullmatch(r"(/[A-Za-z_][A-Za-z0-9_]*)+", name)
                or name in reserved or name.startswith(prefix + "motor/")):
            raise ValueError("Invalid or duplicate IMU topic")
        reserved.add(name)


class Capture:
    def __init__(self, capacity=512):
        self.queues = {k: queue.Queue(size) for k, size in [
            ("serial", capacity), ("udp", capacity), ("gps", 32), ("video", 2)]}
        self.drops = collections.Counter()
        self.lock = threading.Lock()

    def put(self, kind, payload, stamp=None):
        item = (time.time_ns() if stamp is None else stamp, payload)
        q = self.queues[kind]
        with self.lock:
            if q.full():
                try:
                    q.get_nowait()
                    self.drops[kind] += 1
                except queue.Empty:
                    pass
            q.put_nowait(item)

    def drain(self):
        for _ in range(32):
            empty = True
            for key in ("serial", "udp", "gps", "video"):
                try:
                    stamp, value = self.queues[key].get_nowait()
                except queue.Empty:
                    continue
                empty = False
                yield key, stamp, value
            if empty:
                break


class Timing:
    def __init__(self):
        self.last = {}
        self.loss = collections.Counter()
        self.resets = collections.Counter()

    def observe(self, data, stamp):
        name = data["id"]
        seq = data.get("seq")
        clock = data.get("t_us")
        for n, limit in ((seq, 2**32), (clock, 2**53)):
            if n is not None and (type(n) is not int or not 0 <= n < limit):
                raise ValueError("Invalid sequence or clock")
        prev, before = self.last.get(name, (None, None))
        reset = clock is not None and before is not None and clock < before
        if seq is not None and prev is not None and not reset:
            distance = (seq - prev) & 0xffffffff
            if 1 < distance < 0x80000000:
                self.loss[name] += distance - 1
            if distance >= 0x80000000:
                reset = True
        if reset:
            self.resets[name] += 1
        self.last[name] = seq, clock
        return {"id": name, "seq": seq, "t_us": clock, "host_ns": str(stamp),
                "missing": self.loss[name], "clock_or_order": self.resets[name]}
