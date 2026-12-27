"""Exercise the installed GUI in Xvfb with synthetic serial and CAN traffic."""
import os
import pty
import runpy
import select
import socket
import tkinter as tk
import tempfile
from unittest.mock import patch

app = runpy.run_path("/usr/bin/techabj-debug")
io = app["io"]
assert io.crc(bytes.fromhex("01 03 00 00 00 0A")) == b"\xc5\xcd"
assert io.describe(io.can_frame("123", b"\xab", False)) == "123  AB"
assert io.describe(io.can_frame("1234567", b"\xaf", True)) == "01234567  AF"
for ident, data in [("800", b""), ("123", bytes(9))]:
    try:
        io.can_frame(ident, data, False)
        raise AssertionError()
    except ValueError:
        pass
assert io.modem_summary("modem.generic.imei : 123\nmodem.generic.signal-quality.value : 73") == "信号 % 73"
root = tk.Tk()
home = tempfile.TemporaryDirectory()
os.environ["HOME"] = home.name
gui = app["Console"](root)
root.geometry("850x450")
root.update()
master, slave = pty.openpty()
gui.device.set(os.ttyname(slave))
gui.connect()
os.write(master, b"\xaa\xbb")
gui.receive()
assert "AA BB" in gui.log.get("1.0", "end")
connected = gui.bus
gui.armed.set(True)
gui.lang.invoke()
root.update()
assert all(widget.winfo_ismapped() for widget, _ in gui.labels)
assert "Device Console" in root.title() and gui.toggle.cget("text") == "Disconnect"
assert gui.bus is connected and not gui.armed.get()
assert gui.pref.read_bytes() == b"en" and "AA BB" in gui.log.get("1.0", "end")
gui.lang.invoke()
assert "设备调试台" in root.title() and gui.toggle.cget("text") == "断开"
assert gui.pref.read_bytes() == b"zh" and gui.bus is connected
gui.data.set("01 03 00 00 00 0a")
gui.check.set(True)
gui.transmit()
assert not select.select([master], [], [], 0.1)[0]
with patch("tkinter.messagebox.askyesno", return_value=True):
    gui.armed.set(True)
    gui.transmit()
    assert not gui.armed.get()
    assert select.select([master], [], [], 1)[0]
    assert os.read(master, 8).hex() == "01030000000ac5cd"
    gui.connect()
    gui.mode.set("GPS / NMEA")
    gui.scan()
    gui.device.set(os.ttyname(slave))
    gui.connect()
    sample = b"$GPGGA,123519,4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,*47\r\n"
    os.write(master, sample[:30])
    gui.receive()
    os.write(master, sample[30:] + sample.replace(b"*47", b"*00"))
    gui.receive()
    text = gui.log.get("1.0", "end")
    assert "已定位" in text and "GGA 无效" in text and "48.117" not in text
    gui.connect()
    gui.mode.set("SocketCAN")
    gui.scan()
    one, two = socket.socketpair(type=socket.SOCK_DGRAM)
    one.setblocking(False)
    two.settimeout(2)
    with patch.object(io, "can_open", return_value=one):
        gui.connect()
        two.send(io.can_frame("12", bytes.fromhex("cafe"), False))
        gui.receive()
        assert "012  CA FE" in gui.log.get("1.0", "end")
        gui.data.set("FE DC")
        gui.armed.set(True)
        gui.transmit()
        assert io.describe(two.recv(16)) == "123  FE DC"
        gui.close()
home.cleanup()
print("GUI, UART, Modbus CRC, CAN codec, GPS privacy and modem summary passed")
