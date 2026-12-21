"""懸浮球視窗的 Win32 與幾何工具：圓形／膠囊外框、拖曳定位、展開縮合與防錄製"""
from __future__ import annotations

import ctypes
import ctypes.wintypes as wt
from typing import Any

# 使用獨立的 WinDLL 實例，避免改動全域 ctypes.windll.user32 的 argtypes 而影響 pywebview
user32 = ctypes.WinDLL("user32")
gdi32 = ctypes.WinDLL("gdi32")
dwmapi = ctypes.WinDLL("dwmapi")

DOT_SIZE = 52
CARD_RADIUS = 8
# 卡片實際高度由介面量好內容後回報；這裡只是第一次畫出來之前的大小
IDLE_CARD_SIZE = (300, 300)
REC_CARD_SIZE = (300, 240)

GWL_EXSTYLE = -20
WS_EX_TOOLWINDOW = 0x00000080
WS_EX_APPWINDOW = 0x00040000
HWND_TOPMOST = wt.HWND(-1)
SWP_NOSIZE = 0x0001
SWP_NOMOVE = 0x0002
SWP_NOZORDER = 0x0004
SWP_NOACTIVATE = 0x0010
SWP_SHOWWINDOW = 0x0040
MONITOR_DEFAULTTONEAREST = 2
WDA_NONE = 0x00000000
WDA_EXCLUDEFROMCAPTURE = 0x00000011
DWMWA_WINDOW_CORNER_PREFERENCE = 33
DWMWA_BORDER_COLOR = 34
DWMWA_SYSTEMBACKDROP_TYPE = 38
DWMSBT_NONE = 1
DWMWCP_DONOTROUND = 1
DWMWCP_ROUND = 2
DWMWA_COLOR_DEFAULT = 0xFFFFFFFF


def _sig(fn, restype, *argtypes):
    fn.restype = restype
    fn.argtypes = argtypes


_sig(user32.GetWindowRect, wt.BOOL, wt.HWND, ctypes.POINTER(wt.RECT))
_sig(user32.SetWindowPos, wt.BOOL, wt.HWND, wt.HWND, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wt.UINT)
_sig(user32.SetWindowRgn, ctypes.c_int, wt.HWND, wt.HRGN, wt.BOOL)
_sig(user32.GetWindowLongW, ctypes.c_long, wt.HWND, ctypes.c_int)
_sig(user32.SetWindowLongW, ctypes.c_long, wt.HWND, ctypes.c_int, ctypes.c_long)
_sig(user32.GetCursorPos, wt.BOOL, ctypes.POINTER(wt.POINT))
_sig(user32.GetForegroundWindow, wt.HWND)
_sig(user32.MonitorFromWindow, wt.HMONITOR, wt.HWND, wt.DWORD)
_sig(user32.MonitorFromPoint, wt.HMONITOR, wt.POINT, wt.DWORD)
_sig(user32.GetMonitorInfoW, wt.BOOL, wt.HMONITOR, ctypes.c_void_p)
_sig(user32.SetWindowDisplayAffinity, wt.BOOL, wt.HWND, wt.DWORD)
_sig(gdi32.CreateRoundRectRgn, wt.HRGN, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
     ctypes.c_int)
_sig(gdi32.DeleteObject, wt.BOOL, wt.HGDIOBJ)
_sig(dwmapi.DwmSetWindowAttribute, ctypes.c_long, wt.HWND, wt.DWORD, ctypes.c_void_p, wt.DWORD)
try:
    _sig(user32.GetDpiForWindow, wt.UINT, wt.HWND)
except AttributeError:
    pass


class _MonitorInfo(ctypes.Structure):
    _fields_ = [("cbSize", wt.DWORD), ("rcMonitor", wt.RECT), ("rcWork", wt.RECT), ("dwFlags", wt.DWORD)]


# ---- 純幾何計算（方便測試，不依賴視窗） ----
def clamp_rect(x: int, y: int, w: int, h: int, work: tuple[int, int, int, int], margin: int = 8) -> tuple[int, int]:
    """把視窗限制在螢幕工作區內，避免拖出畫面或拔掉外接螢幕後找不到"""
    wl, wt_, wr, wb = work
    max_x = max(wl, wr - w - margin)
    max_y = max(wt_, wb - h - margin)
    min_x = min(wl + margin, max_x)
    min_y = min(wt_ + margin, max_y)
    return max(min_x, min(int(x), max_x)), max(min_y, min(int(y), max_y))


def default_dot_pos(work: tuple[int, int, int, int], size: int, margin: int = 28) -> tuple[int, int]:
    """初次開啟懸浮球時的預設位置：主螢幕右側偏上"""
    wl, wt_, wr, wb = work
    x = wr - size - margin
    y = wt_ + max(margin, min(120, (wb - wt_ - size) // 4))
    return clamp_rect(x, y, size, size, work, margin=8)


def compute_resize(
    cur_rect: tuple[int, int, int, int],
    target_w: int,
    target_h: int,
    work: tuple[int, int, int, int],
    anchor: str,
    expanding: bool,
    v_anchor: str = "top",
    margin: int = 8,
) -> tuple[int, int, str, str]:
    """依圓點所在象限決定展開方向：靠右往左展、靠下往上展，縮回時回到原角落"""
    x, y, cur_w, cur_h = cur_rect
    wl, wt_, wr, wb = work
    if expanding:
        anchor = "right" if (x + cur_w / 2) >= (wl + wr) / 2 else "left"
        v_anchor = "bottom" if (y + cur_h / 2) >= (wt_ + wb) / 2 else "top"
    nx = (x + cur_w) - target_w if anchor == "right" else x
    ny = (y + cur_h) - target_h if v_anchor == "bottom" else y
    nx, ny = clamp_rect(nx, ny, target_w, target_h, work, margin=margin)
    return nx, ny, anchor, v_anchor


# ---- Win32 視窗操作 ----
def _dpi_aware_thread() -> None:
    try:
        user32.SetThreadDpiAwarenessContext.restype = ctypes.c_void_p
        user32.SetThreadDpiAwarenessContext(ctypes.c_void_p(-4))
    except AttributeError:
        pass


def hwnd_of(window: Any) -> int | None:
    form = getattr(window, "native", None)
    if form is None:
        return None
    try:
        return int(form.Handle.ToInt32())
    except Exception:  # noqa: BLE001
        return None


def dpi_scale(hwnd: int | None) -> float:
    if not hwnd:
        return 1.0
    try:
        dpi = user32.GetDpiForWindow(hwnd)
        return dpi / 96.0 if dpi else 1.0
    except Exception:  # noqa: BLE001
        return 1.0


def window_rect(hwnd: int) -> tuple[int, int, int, int]:
    _dpi_aware_thread()
    r = wt.RECT()
    user32.GetWindowRect(hwnd, ctypes.byref(r))
    return r.left, r.top, r.right - r.left, r.bottom - r.top


def monitor_work_area(hwnd: int | None = None, pt: tuple[int, int] | None = None) -> tuple[int, int, int, int]:
    """回傳實際像素的螢幕工作區 (left, top, right, bottom)"""
    _dpi_aware_thread()
    if hwnd:
        hmon = user32.MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST)
    else:
        p = wt.POINT(int(pt[0]), int(pt[1])) if pt else wt.POINT(0, 0)
        hmon = user32.MonitorFromPoint(p, MONITOR_DEFAULTTONEAREST)
    info = _MonitorInfo()
    info.cbSize = ctypes.sizeof(_MonitorInfo)
    if hmon and user32.GetMonitorInfoW(hmon, ctypes.byref(info)):
        r = info.rcWork
        return r.left, r.top, r.right, r.bottom
    return 0, 0, 1920, 1080


def _dwm_set_int(hwnd: int, attr: int, value: int) -> bool:
    v = ctypes.c_uint32(value & 0xFFFFFFFF)
    try:
        return dwmapi.DwmSetWindowAttribute(hwnd, attr, ctypes.byref(v), ctypes.sizeof(v)) == 0
    except Exception:  # noqa: BLE001
        return False


def apply_shape(hwnd: int, width: int, height: int, expanded: bool, scale: float = 1.0) -> None:
    """圓點裁成圓形；展開的卡片在 Windows 11 交給 DWM 畫反鋸齒圓角、細邊框與陰影，舊版 Windows 退回圓角裁切"""
    if width <= 0 or height <= 0:
        return
    # Windows 11 會用系統背景色填滿整個視窗矩形、不管裁切區域，圓點四角就會多出一塊深色方框
    _dwm_set_int(hwnd, DWMWA_SYSTEMBACKDROP_TYPE, DWMSBT_NONE)
    if expanded:
        if _dwm_set_int(hwnd, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND):
            user32.SetWindowRgn(hwnd, None, True)
            return
        diam = int(round(CARD_RADIUS * 2 * scale)) + 1
    else:
        _dwm_set_int(hwnd, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND)
        diam = min(width, height) + 1
    # CreateRoundRectRgn 右下界不含邊界像素，+1 讓圓弧邊框完整不被切掉
    hrgn = gdi32.CreateRoundRectRgn(0, 0, width + 1, height + 1, diam, diam)
    if hrgn and not user32.SetWindowRgn(hwnd, hrgn, True):
        gdi32.DeleteObject(hrgn)


def set_border_color(hwnd: int, rgb: tuple[int, int, int] | None) -> None:
    """Windows 11 的視窗邊框顏色；錄音中用紅框提醒，None 還原系統預設"""
    color = DWMWA_COLOR_DEFAULT if rgb is None else (rgb[0] | (rgb[1] << 8) | (rgb[2] << 16))
    _dwm_set_int(hwnd, DWMWA_BORDER_COLOR, color)


def set_capture_excluded(hwnd: int, exclude: bool) -> None:
    """Windows 10 2004+ 支援：讓懸浮球只顯示在自己螢幕上，不會被錄進螢幕錄影或分享畫面"""
    try:
        user32.SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE if exclude else WDA_NONE)
    except Exception:  # noqa: BLE001
        pass


def _invoke_ui(form: Any, fn) -> None:
    """在 WinForms UI 執行緒上執行（必要時透過 Invoke），確保 Form 屬性與 Handle 安全"""
    if getattr(form, "InvokeRequired", False) is True:
        from System import Func, Type  # noqa: PLC0415
        form.Invoke(Func[Type](fn))
    else:
        fn()


def configure_floating_window(
    window: Any,
    exclude_capture: bool = True,
    saved_pos: list | None = None,
    expanded: bool = False,
    logical_size: tuple[int, int] | None = None,
    show: bool = True,
) -> tuple[str, str]:
    """套用懸浮球樣式（不佔工作列、圓形／圓角裁切、防錄製、定位並顯示），回傳 (anchor, v_anchor)"""
    form = getattr(window, "native", None)
    if form is None:
        return "right", "top"
    anchor_box = ["right", "top"]

    def _apply():
        hwnd = hwnd_of(window)
        if not hwnd:
            return
        scale = dpi_scale(hwnd)
        dot_px = int(round(DOT_SIZE * scale))
        if logical_size is not None:
            cur_w = int(round(logical_size[0] * scale))
            cur_h = int(round(logical_size[1] * scale))
        else:
            _x, _y, cur_w, cur_h = window_rect(hwnd)
        if isinstance(saved_pos, list) and len(saved_pos) == 2:
            work = monitor_work_area(pt=(saved_pos[0], saved_pos[1]))
            dot_x, dot_y = clamp_rect(saved_pos[0], saved_pos[1], dot_px, dot_px, work)
            anchor = "right" if (dot_x + dot_px / 2) >= (work[0] + work[2]) / 2 else "left"
            v_anchor = "bottom" if (dot_y + dot_px / 2) >= (work[1] + work[3]) / 2 else "top"
        else:
            work = monitor_work_area()
            dot_x, dot_y = default_dot_pos(work, dot_px)
            anchor, v_anchor = "right", "top"
        if expanded:
            nx, ny, anchor, v_anchor = compute_resize(
                (dot_x, dot_y, dot_px, dot_px), cur_w, cur_h, work, anchor, expanding=True, v_anchor=v_anchor,
            )
        else:
            nx, ny = dot_x, dot_y
        anchor_box[0], anchor_box[1] = anchor, v_anchor

        # 不動 WinForms.ShowInTaskbar（會重建 HWND 導致 WebView2 初始化 E_ABORT），
        # 直接在隱藏狀態改 WS_EX_TOOLWINDOW 且拿掉 WS_EX_APPWINDOW，就不會出現在工作列與 Alt+Tab
        ex = user32.GetWindowLongW(hwnd, GWL_EXSTYLE)
        user32.SetWindowLongW(hwnd, GWL_EXSTYLE, (ex | WS_EX_TOOLWINDOW) & ~WS_EX_APPWINDOW)
        set_capture_excluded(hwnd, exclude_capture)
        set_bounds(hwnd, nx, ny, cur_w, cur_h, topmost=True, expanded=expanded)
        if show:
            try:
                form.Show()
            except Exception:  # noqa: BLE001
                pass
            # Show() 後再確認一次位置、置頂與裁切，避免 WinForms 重設邊界
            set_bounds(hwnd, nx, ny, cur_w, cur_h, topmost=True, expanded=expanded)

    _invoke_ui(form, _apply)
    return anchor_box[0], anchor_box[1]


def sync_region(window: Any, expanded: bool = False) -> None:
    hwnd = hwnd_of(window)
    if not hwnd:
        return
    _x, _y, w, h = window_rect(hwnd)
    apply_shape(hwnd, w, h, expanded, dpi_scale(hwnd))


def set_bounds(hwnd: int, x: int, y: int, w: int, h: int, topmost: bool = True, expanded: bool = False) -> None:
    _dpi_aware_thread()
    flags = SWP_NOACTIVATE | (0 if topmost else SWP_NOZORDER)
    user32.SetWindowPos(hwnd, HWND_TOPMOST if topmost else None, int(x), int(y), int(w), int(h), flags)
    apply_shape(hwnd, int(w), int(h), expanded, dpi_scale(hwnd))


def move_window(hwnd: int, x: int, y: int) -> None:
    _dpi_aware_thread()
    user32.SetWindowPos(hwnd, None, int(x), int(y), 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE)


def ensure_topmost(hwnd: int) -> None:
    user32.SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE)


def cursor_pos() -> tuple[int, int]:
    _dpi_aware_thread()
    pt = wt.POINT()
    user32.GetCursorPos(ctypes.byref(pt))
    return pt.x, pt.y


def foreground_hwnd() -> int:
    return int(user32.GetForegroundWindow() or 0)
