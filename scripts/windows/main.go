// Windows x64 portable launcher. The packager builds this file next to a
// verified Vite output tree. No data directory, interpreter or installer.
package main

import (
	"crypto/sha256"
	"embed"
	"fmt"
	"io/fs"
	"net"
	"net/http"
	"os"
	"path"
	"runtime"
	"strings"
	"sync/atomic"
	"syscall"
	"time"
	"unsafe"
)

//go:embed dist
var site embed.FS

var inlineHash string
var version = "dev"
var appURL, title, className string
var control atomic.Uintptr
var pageLoaded atomic.Bool
var user = syscall.NewLazyDLL("user32.dll")
var kernel = syscall.NewLazyDLL("kernel32.dll")
var shell = syscall.NewLazyDLL("shell32.dll")

func wide(s string) *uint16 {
	p, err := syscall.UTF16PtrFromString(s)
	if err != nil {
		panic(err)
	}
	return p
}

func message(msg string) {
	user.NewProc("MessageBoxW").Call(0, uintptr(unsafe.Pointer(wide(msg))), uintptr(unsafe.Pointer(wide(title))), 0x30)
}

func openBrowser() {
	result, _, _ := shell.NewProc("ShellExecuteW").Call(0, uintptr(unsafe.Pointer(wide("open"))), uintptr(unsafe.Pointer(wide(appURL))), 0, 0, 1)
	if result <= 32 {
		message("请在浏览器中打开 / Open in a browser:\n" + appURL)
	}
}

// Supply deterministic MIME types even with a minimal Windows registry.
var types = map[string]string{
	".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
	".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml",
	".urdf": "application/xml", ".dae": "model/vnd.collada+xml",
	".md": "text/plain; charset=utf-8", "": "text/plain; charset=utf-8",
}

func serve(w http.ResponseWriter, r *http.Request) {
	if "http://"+r.Host+"/" != appURL || (r.Header.Get("Origin") != "" && r.Header.Get("Origin")+"/" != appURL) || r.Header.Get("Sec-Fetch-Site") == "cross-site" {
		http.Error(w, "Forbidden", 403)
		return
	}
	if r.URL.Path == "/api/capture" {
		studioAPI(w, r)
		return
	}
	if strings.HasPrefix(r.URL.Path, "/api/") {
		assistant(w, r)
		return
	}
	if r.Method != "GET" && r.Method != "HEAD" {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, "Read only", 405)
		return
	}
	name := strings.TrimPrefix(r.URL.Path, "/")
	if name == "" {
		name = "index.html"
	}
	if !fs.ValidPath(name) || strings.Contains(name, "\\") {
		http.NotFound(w, r)
		return
	}
	data, err := site.ReadFile("dist/" + name)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	h := w.Header()
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("Cross-Origin-Resource-Policy", "same-origin")
	h.Set("Cache-Control", "no-store")
	h.Set("Content-Security-Policy", "default-src 'none'; script-src 'self' 'wasm-unsafe-eval' 'sha256-"+inlineHash+"'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src blob:; connect-src 'self' blob:; worker-src 'self' blob:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
	h.Set("Content-Type", types[path.Ext(name)])
	h.Set("Content-Length", fmt.Sprint(len(data)))
	if r.Method == "GET" {
		_, _ = w.Write(data)
		if strings.HasPrefix(name, "assets/index-") && strings.HasSuffix(name, ".js") && !pageLoaded.Swap(true) {
			if window := control.Load(); window != 0 {
				user.NewProc("PostMessageW").Call(window, browserReady, 0, 0)
			}
		}
	}
}

// Win32 layouts for amd64. Only this thread owns the control window.
type windowClass struct {
	size, style                        uint32
	proc                               uintptr
	classExtra, windowExtra            int32
	instance, icon, cursor, background uintptr
	menu, name                         *uint16
	smallIcon                          uintptr
}
type msg struct {
	hwnd           uintptr
	id             uint32
	wparam, lparam uintptr
	time           uint32
	x, y           int32
	private        uint32
}

const (
	wmClose      = 0x10
	wmDestroy    = 2
	wmCommand    = 0x111
	reopen       = 0x8001
	browserReady = 0x8002
)

func windowProc(hwnd, id, wparam, lparam uintptr) uintptr {
	switch id {
	case wmDestroy:
		control.Store(0)
		user.NewProc("PostQuitMessage").Call(0)
		return 0
	case browserReady:
		user.NewProc("SetDlgItemTextW").Call(hwnd, 103, uintptr(unsafe.Pointer(wide("网页已载入   /   Page loaded"))))
		return 0
	case reopen:
		user.NewProc("ShowWindow").Call(hwnd, 9)
		user.NewProc("SetForegroundWindow").Call(hwnd)
		openBrowser()
		return 0
	case wmCommand:
		switch wparam & 0xffff {
		case 101:
			openBrowser()
		case 102:
			user.NewProc("DestroyWindow").Call(hwnd)
		}
		return 0
	}
	v, _, _ := user.NewProc("DefWindowProcW").Call(hwnd, id, wparam, lparam)
	return v
}

func controlWindow(noBrowser bool) {
	instance, _, _ := kernel.NewProc("GetModuleHandleW").Call(0)
	icon, _, _ := user.NewProc("LoadIconW").Call(instance, 1)
	cursor, _, _ := user.NewProc("LoadCursorW").Call(0, 32512)
	wc := windowClass{proc: syscall.NewCallback(windowProc), instance: instance, icon: icon, smallIcon: icon, cursor: cursor, background: 16, name: wide(className)}
	wc.size = uint32(unsafe.Sizeof(wc))
	atom, _, _ := user.NewProc("RegisterClassExW").Call(uintptr(unsafe.Pointer(&wc)))
	if atom == 0 {
		message("Cannot register launcher window")
		os.Exit(1)
	}
	create := user.NewProc("CreateWindowExW")
	hwnd, _, _ := create.Call(0, atom, uintptr(unsafe.Pointer(wide(title+"  |  "+appURL))), 0x00ca0000, 0x80000000, 0x80000000, 476, 248, 0, 0, instance, 0)
	if hwnd == 0 {
		message("Cannot create launcher window")
		os.Exit(1)
	}
	font, _, _ := syscall.NewLazyDLL("gdi32.dll").NewProc("GetStockObject").Call(17)
	add := func(kind, caption string, x, y, w, h, id, style uintptr) {
		child, _, _ := create.Call(0, uintptr(unsafe.Pointer(wide(kind))), uintptr(unsafe.Pointer(wide(caption))), 0x50000000|style, x, y, w, h, hwnd, id, instance, 0)
		user.NewProc("SendMessageW").Call(child, 0x30, font, 1)
	}
	add("STATIC", "VEKIRO    /    ROBOTICS WORKBENCH    /    "+version, 22, 18, 418, 20, 0, 0)
	add("EDIT", appURL, 22, 46, 414, 24, 100, 0x00810880)
	add("STATIC", "等待浏览器，未自动打开可复制上方地址。 / Waiting for browser", 22, 80, 428, 24, 103, 0)
	add("STATIC", "关闭本窗口将停止服务，请先保存工程。  Save before closing.", 22, 108, 428, 24, 0, 0)
	add("BUTTON", "打开工作台   /   Open", 22, 145, 198, 36, 101, 0x10001)
	add("BUTTON", "停止并退出   /   Exit", 238, 145, 198, 36, 102, 0x10000)
	control.Store(hwnd)
	if pageLoaded.Load() {
		windowProc(hwnd, browserReady, 0, 0)
	}
	if !noBrowser {
		user.NewProc("ShowWindow").Call(hwnd, 1)
		openBrowser()
	}
	var m msg
	for {
		result, _, _ := user.NewProc("GetMessageW").Call(uintptr(unsafe.Pointer(&m)), 0, 0, 0)
		if int32(result) <= 0 {
			break
		}
		handled, _, _ := user.NewProc("IsDialogMessageW").Call(hwnd, uintptr(unsafe.Pointer(&m)))
		if handled == 0 {
			user.NewProc("TranslateMessage").Call(uintptr(unsafe.Pointer(&m)))
			user.NewProc("DispatchMessageW").Call(uintptr(unsafe.Pointer(&m)))
		}
	}
}

func main() {
	runtime.LockOSThread()
	kernel.NewProc("SetDefaultDllDirectories").Call(0x800) // LOAD_LIBRARY_SEARCH_SYSTEM32
	title = "Vekiro " + version
	exe, err := os.Executable()
	if err != nil {
		message("Cannot locate application")
		os.Exit(1)
	}
	className = fmt.Sprintf("Vekiro.%x", sha256.Sum256([]byte(strings.ToLower(exe)+version)))
	mode := ""
	if len(os.Args) > 1 {
		mode = os.Args[1]
	}
	if mode != "" && mode != "--stop" && mode != "--status" && mode != "--no-browser" {
		os.Exit(2)
	}
	mutex, _, last := kernel.NewProc("CreateMutexW").Call(0, 0, uintptr(unsafe.Pointer(wide("Local\\"+className))))
	if mutex == 0 {
		message("Cannot create launcher lock")
		os.Exit(1)
	}
	defer syscall.CloseHandle(syscall.Handle(mutex))
	if last == syscall.ERROR_ALREADY_EXISTS {
		for i := 0; i < 80; i++ {
			h, _, _ := user.NewProc("FindWindowW").Call(uintptr(unsafe.Pointer(wide(className))), 0)
			if h != 0 {
				switch mode {
				case "--stop":
					user.NewProc("PostMessageW").Call(h, wmClose, 0, 0)
				case "--status", "--no-browser":
					var buf [256]uint16
					user.NewProc("GetWindowTextW").Call(h, uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)))
					fmt.Println(strings.TrimPrefix(syscall.UTF16ToString(buf[:]), title+"  |  "))
				default:
					user.NewProc("PostMessageW").Call(h, reopen, 0, 0)
				}
				return
			}
			time.Sleep(50 * time.Millisecond)
		}
		os.Exit(3)
	}
	if mode == "--status" || mode == "--stop" {
		os.Exit(1)
	}
	ln, err := net.Listen("tcp4", "127.0.0.1:5181")
	if err != nil {
		ln, err = net.Listen("tcp4", "127.0.0.1:0")
	}
	if err != nil {
		message("无法开启本机服务 / Local server unavailable")
		os.Exit(1)
	}
	appURL = "http://" + ln.Addr().String() + "/"
	server := http.Server{Handler: http.HandlerFunc(serve), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second, IdleTimeout: 30 * time.Second, WriteTimeout: 105 * time.Second, MaxHeaderBytes: 32768}
	go func() {
		if err := server.Serve(ln); err != http.ErrServerClosed {
			message("本机服务已停止 / Local server stopped")
			os.Exit(1)
		}
	}()
	if mode == "--no-browser" {
		fmt.Println(appURL)
	}
	controlWindow(mode == "--no-browser")
	server.Close()
}
