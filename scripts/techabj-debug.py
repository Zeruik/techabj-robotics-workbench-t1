#!/usr/bin/python3 -I
import queue
import sys
import threading
import time
import tkinter as tk
from tkinter import messagebox, ttk
from tkinter.scrolledtext import ScrolledText

import serial
from serial.tools.list_ports import comports

sys.path.insert(0, "/usr/share/techabj-t1")
import t1_io as io


class Console:
    def __init__(self, root):
        self.root = root
        self.bus = None
        self.results = queue.SimpleQueue()
        self.mode = tk.StringVar(value="RS-485 / UART")
        self.device = tk.StringVar()
        self.baud = tk.StringVar(value="115200")
        self.fmt = tk.StringVar(value="8N1")
        self.ident = tk.StringVar(value="123")
        self.data = tk.StringVar()
        self.ext = tk.BooleanVar()
        self.check = tk.BooleanVar()
        self.armed = tk.BooleanVar()
        self.location = tk.BooleanVar()
        self.status = tk.StringVar(value="未连接")
        self.cell = tk.StringVar(value="4G / LTE")
        root.title("TECHABJ T1   /   设备调试台")
        root.geometry("940x580")
        root.minsize(850, 450)
        root.configure(padx=16, pady=12)

        def row():
            bar = ttk.Frame(root)
            bar.pack(fill="x", pady=5)
            return bar

        def button(bar, text, command):
            item = ttk.Button(bar, text=text, command=command)
            item.pack(side="left", padx=3)
            return item

        def combo(bar, var, values, width, state="readonly"):
            item = ttk.Combobox(bar, textvariable=var, values=values, width=width, state=state)
            item.pack(side="left", padx=3)
            return item

        top = row()
        self.refresh = button(top, "检查 4G", self.probe)
        ttk.Label(top, textvariable=self.cell).pack(side="left", padx=10)
        bar = row()
        self.selector = combo(bar, self.mode, ["RS-485 / UART", "SocketCAN", "GPS / NMEA"], 16)
        self.selector.bind("<<ComboboxSelected>>", self.scan)
        self.port = combo(bar, self.device, [], 26, "normal")
        self.rate = combo(bar, self.baud, [4800, 9600, 19200, 38400, 57600, 115200, 460800, 921600], 9, "normal")
        self.format = combo(bar, self.fmt, ["8N1", "8E1", "8O1", "8N2"], 5)
        self.rescan = button(bar, "扫描", self.scan)
        self.toggle = button(bar, "连接", self.connect)
        options = row()
        ttk.Checkbutton(options, text="显示位置", variable=self.location, command=self.clear).pack(side="left")
        button(options, "清空", self.clear)
        ttk.Label(options, textvariable=self.status).pack(side="right")
        self.log = ScrolledText(root, bg="#101b29", fg="#b6eddd", font=("TkFixedFont", 11),
                                padx=10, pady=8, relief="flat", state="disabled")
        self.log.pack(fill="both", expand=True)
        bar = row()
        ttk.Label(bar, text="CAN ID (HEX)").pack(side="left")
        ttk.Entry(bar, textvariable=self.ident, width=10).pack(side="left", padx=5)
        ttk.Checkbutton(bar, variable=self.ext, text="扩展帧").pack(side="left")
        ttk.Checkbutton(bar, variable=self.check, text="串口追加 Modbus CRC").pack(side="left", padx=12)
        ttk.Checkbutton(bar, variable=self.armed, text="允许单次发送").pack(side="right")
        bar = row()
        ttk.Label(bar, text="HEX").pack(side="left")
        ttk.Entry(bar, textvariable=self.data).pack(side="left", fill="x", expand=True, padx=10)
        button(bar, "单次发送", self.transmit)
        self.scan()
        self.probe()
        root.after(30, self.tick)
        root.protocol("WM_DELETE_WINDOW", self.close)

    def scan(self, event=None):
        self.can = self.mode.get() == "SocketCAN"
        self.gps = self.mode.get().startswith("GPS")
        names = io.interfaces() if self.can else sorted(p.device for p in comports())
        self.port.configure(values=names)
        self.device.set(names[0] if names else "")
        self.rate.configure(state="disabled" if self.can else "normal")
        self.format.configure(state="disabled" if self.can else "readonly")
        if event:
            self.baud.set("9600" if self.gps else "115200")
            self.clear()
            self.data.set("")
            self.location.set(False)

    def probe(self):
        self.refresh.configure(state="disabled")
        def work():
            self.results.put(io.modem())
        threading.Thread(target=work, daemon=True).start()

    def clear(self):
        self.log.configure(state="normal")
        self.log.delete("1.0", "end")
        self.log.configure(state="disabled")

    def connect(self):
        self.armed.set(False)
        if self.bus is not None:
            self.bus.close()
            self.bus = None
            self.toggle.configure(text="连接")
            self.status.set("已断开")
            self.selector.configure(state="readonly")
            self.port.configure(state="normal")
            self.rescan.configure(state="normal")
            self.rate.configure(state="disabled" if self.can else "normal")
            self.format.configure(state="disabled" if self.can else "readonly")
            return
        try:
            name = self.device.get().strip()
            if self.can:
                self.bus = io.can_open(name)
            else:
                fmt = self.fmt.get()
                self.bus = serial.Serial(name, int(self.baud.get()), parity=fmt[1], stopbits=int(fmt[2]),
                                         timeout=0, write_timeout=0.4, exclusive=True)
        except (OSError, ValueError) as exc:
            self.status.set(str(exc))
            return
        self.pending = b""
        self.rx = self.tx = 0
        for widget in (self.selector, self.port, self.rate, self.format, self.rescan):
            widget.configure(state="disabled")
        self.toggle.configure(text="断开")
        self.status.set("监听中 · 默认禁止发送")

    def append(self, text):
        self.log.configure(state="normal")
        self.log.insert("end", time.strftime("%H:%M:%S  ") + text + "\n")
        if int(self.log.index("end").split(".")[0]) > 1100:
            self.log.delete("1.0", "101.0")
        self.log.see("end")
        self.log.configure(state="disabled")
        self.status.set(f"RX {self.rx}  TX {self.tx}  " + ("帧" if self.can else "字节"))

    def transmit(self):
        allowed = self.armed.get()
        self.armed.set(False)
        if self.bus is None or self.gps or not allowed:
            self.status.set("请连接并允许单次发送，GPS 仅接收")
            return
        try:
            data = bytes.fromhex(self.data.get())
            if not data or len(data) > 254:
                raise ValueError("请输入 1–254 字节 HEX")
            if self.can:
                data = io.can_frame(self.ident.get(), data, self.ext.get())
            elif self.check.get():
                data += io.crc(data)
            label = io.describe(data) if self.can else data.hex(" ").upper()
            if not messagebox.askyesno("确认发送至 " + self.device.get(), label):
                return
            count = self.bus.send(data) if self.can else self.bus.write(data)
            if count != len(data):
                raise OSError("发送不完整")
            self.tx += 1 if self.can else count
            self.append("TX  " + label)
        except (ValueError, OSError, AttributeError) as exc:
            self.status.set(str(exc))

    def receive(self):
        if self.can:
            for _ in range(50):
                try:
                    data = self.bus.recv(16)
                except BlockingIOError:
                    break
                self.rx += 1
                self.append("RX  " + io.describe(data))
            return
        data = self.bus.read(4096)
        if not data:
            return
        self.rx += len(data)
        if not self.gps:
            self.append("RX  " + data.hex(" ").upper())
            return
        lines = (self.pending + data).split(b"\n")
        self.pending = lines.pop()[-256:]
        for line in lines:
            if line[3:6] != b"GGA":
                continue
            try:
                fix = io.gga(line.decode("ascii"))
                text = "已定位" if fix else "未定位"
                if fix and self.location.get():
                    text += "  %.6f, %.6f   %.1f m" % fix
                self.append(text)
            except ValueError:
                self.append("GGA 无效")

    def tick(self):
        if not self.results.empty():
            self.cell.set(self.results.get())
            self.refresh.configure(state="normal")
        if self.bus is not None:
            try:
                self.receive()
            except (OSError, ValueError) as exc:
                self.connect()
                self.status.set(str(exc))
        self.root.after(30, self.tick)

    def close(self):
        if self.bus is not None:
            self.bus.close()
        self.root.destroy()


if __name__ == "__main__":
    window = tk.Tk()
    Console(window)
    window.mainloop()
