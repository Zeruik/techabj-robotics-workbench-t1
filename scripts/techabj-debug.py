#!/usr/bin/python3 -I
import queue
from pathlib import Path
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

EN = {
    "设备调试台": "Device Console", "检查 4G": "Check 4G", "扫描": "Scan",
    "连接": "Connect", "断开": "Disconnect", "显示位置": "Show location",
    "清空": "Clear", "扩展帧": "Extended ID", "串口追加 Modbus CRC": "Append Modbus CRC",
    "允许单次发送": "Allow one send", "单次发送": "Send once", "未连接": "Not connected",
    "已断开": "Disconnected", "监听中 · 默认禁止发送": "Listening · TX locked",
    "帧": "frames", "字节": "bytes", "请连接并允许单次发送，GPS 仅接收": "Connect and enable one send. GPS is receive-only.",
    "请输入 1–254 字节 HEX": "Enter 1–254 HEX bytes", "确认发送至 ": "Send to ",
    "发送不完整": "Incomplete transmission", "已定位": "Fix", "未定位": "No fix",
    "GGA 无效": "Invalid GGA", "CAN ID 或长度超出范围": "Invalid CAN ID or length",
    "请选择已启用的 SocketCAN 接口": "Select an active SocketCAN interface",
    "未发现蜂窝设备": "No modem found", "需要安装 modemmanager": "Install modemmanager",
    "请检查 ModemManager 服务和权限": "Check ModemManager and permissions",
}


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
        self.pref = Path.home() / ".config/techabj-t1/console-language"
        self.english = False
        self.raw_cell = "4G / LTE"
        self.cell = tk.StringVar(value="4G / LTE")
        root.title("Vekiro   /   设备调试台")
        root.geometry("940x580")
        root.minsize(850, 450)
        root.configure(padx=16, pady=12, background="#191a1c")
        style = ttk.Style(root)
        style.theme_use("clam")
        style.configure(".", background="#191a1c", foreground="#f6f5f0", bordercolor="#434344",
                        lightcolor="#343539", darkcolor="#343539", focuscolor="#ff602a")
        style.configure("TButton", background="#303032", padding=(5, 5), width=-7)
        style.map("TButton", background=[("active", "#73402d")])
        style.map("TCheckbutton", background=[("active", "#303032")])
        style.configure("TEntry", fieldbackground="#f6f4ec", foreground="#191918", padding=4)
        style.configure("TCombobox", fieldbackground="#f6f4ec", foreground="#191918", arrowsize=13)
        style.map("TCombobox", fieldbackground=[("readonly", "#f6f4ec")], foreground=[("readonly", "#191918")])
        style.configure("Brand.TLabel", foreground="#ff8255", font=("DejaVu Sans", 16, "bold"))
        style.configure("Accent.TButton", background="#ff602a", foreground="#171514")
        style.map("Accent.TButton", background=[("active", "#ff946d")])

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
        ttk.Label(top, text="Vekiro", style="Brand.TLabel").pack(side="left", padx=(0, 16))
        self.lang = ttk.Button(top, text="English", command=self.switch_language)
        self.lang.pack(side="right")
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
        self.toggle.configure(style="Accent.TButton")
        options = row()
        ttk.Checkbutton(options, text="显示位置", variable=self.location, command=self.clear).pack(side="left")
        button(options, "清空", self.clear)
        ttk.Label(options, textvariable=self.status).pack(side="right")
        self.log = ScrolledText(root, bg="#111112", fg="#f0e7db", font=("TkFixedFont", 11),
                                padx=10, pady=8, relief="flat", state="disabled")
        # Reserve space for the controls below, even at the minimum window size.
        self.log.configure(height=4, width=30)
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
        self.labels = [(w, w.cget("text")) for bar in root.winfo_children()
                       for w in bar.winfo_children() if isinstance(w, (ttk.Button, ttk.Checkbutton))
                       and w not in (self.lang, self.toggle)]
        try:
            if self.pref.read_bytes() == b"en":
                self.switch_language(False)
        except OSError:
            pass
        self.scan()
        self.probe()
        self.timer = root.after(30, self.tick)
        root.protocol("WM_DELETE_WINDOW", self.close)

    def tr(self, text):
        return EN.get(text, text) if self.english else text

    def update_cell(self):
        value = self.tr(self.raw_cell)
        if self.english:
            for zh, en in [("状态", "State"), ("注册", "Registration"), ("信号", "Signal"), ("网络", "Network")]:
                value = value.replace(zh, en)
        self.cell.set(value)

    def switch_language(self, save=True):
        self.english = not self.english
        self.root.title("Vekiro   /   " + self.tr("设备调试台"))
        self.lang.configure(text="中文" if self.english else "English")
        for widget, label in self.labels:
            widget.configure(text=self.tr(label))
        self.toggle.configure(text=self.tr("连接" if self.bus is None else "断开"))
        self.armed.set(False)
        self.status.set(self.tr("未连接" if self.bus is None else "监听中 · 默认禁止发送"))
        self.update_cell()
        if save:
            try:
                self.pref.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
                self.pref.write_bytes(b"en" if self.english else b"zh")
            except OSError:
                self.status.set("Cannot save language / 语言偏好保存失败")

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
            self.toggle.configure(text=self.tr("连接"))
            self.status.set(self.tr("已断开"))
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
            self.status.set(self.tr(str(exc)))
            return
        self.pending = b""
        self.rx = self.tx = 0
        for widget in (self.selector, self.port, self.rate, self.format, self.rescan):
            widget.configure(state="disabled")
        self.toggle.configure(text=self.tr("断开"))
        self.status.set(self.tr("监听中 · 默认禁止发送"))

    def append(self, text):
        self.log.configure(state="normal")
        self.log.insert("end", time.strftime("%H:%M:%S  ") + text + "\n")
        if int(self.log.index("end").split(".")[0]) > 1100:
            self.log.delete("1.0", "101.0")
        self.log.see("end")
        self.log.configure(state="disabled")
        self.status.set(f"RX {self.rx}  TX {self.tx}  " + self.tr("帧" if self.can else "字节"))

    def transmit(self):
        allowed = self.armed.get()
        self.armed.set(False)
        if self.bus is None or self.gps or not allowed:
            self.status.set(self.tr("请连接并允许单次发送，GPS 仅接收"))
            return
        try:
            data = bytes.fromhex(self.data.get())
            if not data or len(data) > 254:
                raise ValueError(self.tr("请输入 1–254 字节 HEX"))
            if self.can:
                data = io.can_frame(self.ident.get(), data, self.ext.get())
            elif self.check.get():
                data += io.crc(data)
            label = io.describe(data) if self.can else data.hex(" ").upper()
            if not messagebox.askyesno(self.tr("确认发送至 ") + self.device.get(), label):
                return
            count = self.bus.send(data) if self.can else self.bus.write(data)
            if count != len(data):
                raise OSError(self.tr("发送不完整"))
            self.tx += 1 if self.can else count
            self.append("TX  " + label)
        except (ValueError, OSError, AttributeError) as exc:
            self.status.set(self.tr(str(exc)))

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
                text = self.tr("已定位" if fix else "未定位")
                if fix and self.location.get():
                    text += "  %.6f, %.6f   %.1f m" % fix
                self.append(text)
            except ValueError:
                self.append(self.tr("GGA 无效"))

    def tick(self):
        if not self.results.empty():
            self.raw_cell = self.results.get()
            self.update_cell()
            self.refresh.configure(state="normal")
        if self.bus is not None:
            try:
                self.receive()
            except (OSError, ValueError) as exc:
                self.connect()
                self.status.set(self.tr(str(exc)))
        self.timer = self.root.after(30, self.tick)

    def close(self):
        self.root.after_cancel(self.timer)
        if self.bus is not None:
            self.bus.close()
        self.root.destroy()


if __name__ == "__main__":
    window = tk.Tk()
    Console(window)
    window.mainloop()
