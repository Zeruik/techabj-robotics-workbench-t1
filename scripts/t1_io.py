"""Local instrumentation for Linux. No persistent logging."""
import functools
import math
import operator
from pathlib import Path
import re
import socket
import struct
import subprocess


def gga(line):
    body, sep, check = line.strip().partition("*")
    if not sep or not re.fullmatch(r"[0-9a-fA-F]{2}", check) or not body.startswith("$"):
        raise ValueError("NMEA 格式错误")
    if functools.reduce(operator.xor, body[1:].encode("ascii"), 0) != int(check, 16):
        raise ValueError("NMEA 校验失败")
    parts = body.split(",")
    if len(parts) < 13 or not re.fullmatch(r"\$[A-Z]{2}GGA", parts[0]):
        raise ValueError("需要 GGA")
    if parts[6] not in ("1", "2", "3", "4", "5"):
        return None

    def coordinate(field, direction, normal, reverse, limit):
        digits = 4 if limit == 90 else 5
        if not re.fullmatch(r"[0-9]{" + str(digits) + r"}(?:\.[0-9]+)?", field):
            raise ValueError("坐标格式错误")
        degrees, minutes = divmod(float(field), 100)
        result = degrees + minutes / 60
        if minutes >= 60 or result > limit or direction not in (normal, reverse):
            raise ValueError("坐标无效")
        return result if direction == normal else -result

    lat = coordinate(parts[2], parts[3], "N", "S", 90)
    lon = coordinate(parts[4], parts[5], "E", "W", 180)
    altitude = math.nan
    if parts[9] and parts[11] and parts[10] == parts[12] == "M":
        altitude = float(parts[9]) + float(parts[11])
        if not math.isfinite(altitude):
            raise ValueError("高度无效")
    return lat, lon, altitude


def crc(data):
    value = 0xffff
    for b in data:
        value ^= b
        for _ in range(8):
            value = (value >> 1) ^ (0xa001 if value & 1 else 0)
    return value.to_bytes(2, "little")


def can_frame(identifier, payload, extended):
    number = int(identifier, 16)
    if not 0 <= number <= (0x1fffffff if extended else 0x7ff) or len(payload) > 8:
        raise ValueError("CAN ID 或长度超出范围")
    return struct.pack("=IB3x8s", number | (0x80000000 if extended else 0), len(payload), payload)


def describe(frame):
    key, size, data = struct.unpack("=IB3x8s", frame)
    if key & 0x20000000:
        return "CAN ERROR"
    ident = f"{key & 0x1fffffff:08X}" if key & 0x80000000 else f"{key & 0x7ff:03X}"
    return ident + "  " + (f"RTR {size}" if key & 0x40000000 else data[:size].hex(" ").upper())


def modem_summary(output):
    allowed = {"modem.generic.state": "状态", "modem.3gpp.registration-state": "注册",
               "modem.generic.signal-quality.value": "信号 %",
               "modem.generic.access-technologies.value[1]": "网络"}
    values = {}
    for line in output.splitlines():
        key, _, value = line.partition(":")
        key = key.strip()
        if key in allowed and re.fullmatch(r"[A-Za-z0-9 _+-]{1,32}", value.strip()):
            values[allowed[key]] = value.strip()
    return "   ".join(k + " " + v for k, v in values.items()) or "无状态"


def modem():
    def run(*args):
        return subprocess.run(["mmcli", *args], capture_output=True, text=True,
                              timeout=5, check=True).stdout
    try:
        ids = re.findall(r"/Modem/(\d+)\b", run("-L"))
        return "  |  ".join("#" + i + " " + modem_summary(run("-m", i, "-K"))
                            for i in ids[:3]) or "未发现蜂窝设备"
    except FileNotFoundError:
        return "需要安装 modemmanager"
    except (OSError, subprocess.SubprocessError):
        return "请检查 ModemManager 服务和权限"


def interfaces():
    result = []
    for path in Path("/sys/class/net").glob("*/type"):
        try:
            if path.read_text().strip() == "280":
                result.append(path.parent.name)
        except OSError:
            continue
    return sorted(result)


def can_open(device):
    if device not in interfaces():
        raise ValueError("请选择已启用的 SocketCAN 接口")
    bus = socket.socket(socket.AF_CAN, socket.SOCK_RAW, socket.CAN_RAW)
    try:
        bus.bind((device,))
        bus.setblocking(False)
        return bus
    except Exception:
        bus.close()
        raise
