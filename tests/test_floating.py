import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from huiji import config, floating
from huiji.api import Api


class _FakeEvent:
    def __init__(self):
        self.handlers = []

    def __iadd__(self, fn):
        self.handlers.append(fn)
        return self

    def fire(self, *args):
        for fn in list(self.handlers):
            fn(*args)


class _FakeEvents:
    def __init__(self):
        self.before_show = _FakeEvent()
        self.resized = _FakeEvent()
        self.closed = _FakeEvent()


class _FakeWindow:
    def __init__(self, hwnd=777):
        self.events = _FakeEvents()
        self.native = Mock()
        self.native.Handle.ToInt32.return_value = hwnd
        self.minimize = Mock()
        self.restore = Mock()
        self.show = Mock()
        self.destroy = Mock(side_effect=lambda: self.events.closed.fire())


class FloatingGeometryTests(unittest.TestCase):
    def test_clamp_rect_keeps_window_inside_work_area(self):
        work = (0, 0, 1920, 1040)
        self.assertEqual(floating.clamp_rect(-50, -20, 58, 58, work), (8, 8))
        self.assertEqual(floating.clamp_rect(2500, 1500, 58, 58, work), (1854, 974))
        self.assertEqual(floating.clamp_rect(500, 300, 58, 58, work), (500, 300))

    def test_default_dot_pos_is_near_right_edge(self):
        work = (0, 0, 1920, 1040)
        x, y = floating.default_dot_pos(work, 58)
        self.assertEqual(x, 1920 - 58 - 28)
        self.assertGreaterEqual(y, 28)
        self.assertLessEqual(y, 200)

    def test_compute_resize_expands_left_and_up_when_dot_is_bottom_right(self):
        work = (0, 0, 1920, 1040)
        nx, ny, h_anchor, v_anchor = floating.compute_resize((1834, 900, 58, 58), 328, 356, work, "left", expanding=True)
        self.assertEqual((h_anchor, v_anchor), ("right", "bottom"))
        self.assertEqual((nx, ny), (1564, 602))
        cx, cy, ha2, va2 = floating.compute_resize((nx, ny, 328, 356), 58, 58, work, h_anchor, expanding=False, v_anchor=v_anchor)
        self.assertEqual((ha2, va2), ("right", "bottom"))
        self.assertEqual((cx, cy), (1834, 900))

    def test_compute_resize_expands_right_and_down_when_dot_is_top_left(self):
        work = (0, 0, 1920, 1040)
        nx, ny, h_anchor, v_anchor = floating.compute_resize((24, 120, 58, 58), 328, 356, work, "right", expanding=True)
        self.assertEqual((h_anchor, v_anchor), ("left", "top"))
        self.assertEqual((nx, ny), (24, 120))
        cx, cy, ha2, va2 = floating.compute_resize((nx, ny, 328, 356), 58, 58, work, h_anchor, expanding=False, v_anchor=v_anchor)
        self.assertEqual((ha2, va2), ("left", "top"))
        self.assertEqual((cx, cy), (24, 120))

    def test_configure_floating_window_hides_from_taskbar_without_recreating_handle(self):
        events = []

        class _OrderForm:
            InvokeRequired = False

            @property
            def Handle(self):
                events.append(("Handle",))
                h = Mock()
                h.ToInt32.return_value = 4321
                return h

            def Show(self):
                events.append(("Show",))

        win = Mock(native=_OrderForm())
        with patch.object(floating, "dpi_scale", return_value=1.0), \
                patch.object(floating, "window_rect", return_value=(0, 0, 113, 73)), \
                patch.object(floating, "monitor_work_area", return_value=(0, 0, 1920, 1040)), \
                patch.object(floating, "user32") as u32, \
                patch.object(floating, "set_capture_excluded") as excl, \
                patch.object(floating, "set_bounds") as bounds:
            u32.GetWindowLongW.return_value = floating.WS_EX_APPWINDOW
            anchor = floating.configure_floating_window(
                win, exclude_capture=True, saved_pos=None, expanded=False, logical_size=(58, 58), show=True,
            )
        self.assertEqual(anchor, ("right", "top"))
        self.assertEqual(events, [("Handle",), ("Show",)])
        u32.SetWindowLongW.assert_called_once_with(4321, floating.GWL_EXSTYLE, floating.WS_EX_TOOLWINDOW)
        excl.assert_called_once_with(4321, True)
        self.assertEqual(bounds.call_count, 2)
        self.assertEqual(bounds.call_args.args[3:5], (58, 58))


class FloatingApiTests(unittest.TestCase):
    def _make_api(self, temp: str) -> Api:
        settings = config.Settings(data_dir=str(Path(temp) / "data"))
        with patch.object(config, "load", return_value=settings):
            api = Api()
        api._attach(_FakeWindow(hwnd=100), "http://127.0.0.1:9999/")
        return api

    def test_show_float_creates_collapsed_persistent_dot_and_minimizes_main(self):
        with tempfile.TemporaryDirectory() as temp:
            api = self._make_api(temp)
            fake_mini = _FakeWindow(hwnd=200)
            with patch("huiji.api.webview.create_window", return_value=fake_mini) as create_win, \
                    patch.object(floating, "configure_floating_window", return_value=("right", "top")) as cfg:
                api.show_float()
                create_win.assert_called_once()
                kwargs = create_win.call_args.kwargs
                self.assertEqual(kwargs["width"], floating.DOT_SIZE)
                self.assertEqual(kwargs["height"], floating.DOT_SIZE)
                self.assertTrue(kwargs["hidden"])
                self.assertTrue(kwargs["on_top"])
                self.assertTrue(kwargs["frameless"])
                self.assertFalse(kwargs["easy_drag"])
                self.assertFalse(kwargs["shadow"])
                self.assertIn("collapsed=1", create_win.call_args.args[1])
                api._window.minimize.assert_called_once()
                self.assertTrue(api._mini_stay_open)
                self.assertFalse(api._mini_expanded)
                cfg.assert_called_once_with(
                    fake_mini,
                    exclude_capture=True,
                    saved_pos=None,
                    expanded=False,
                    logical_size=(floating.DOT_SIZE, floating.DOT_SIZE),
                    show=True,
                )

    def test_float_window_has_no_title_so_chrome_skips_it_when_sharing(self):
        # Chrome 選擇分享視窗時會列出所有有標題的視窗，依序抓縮圖；輪到不讓人擷取的懸浮球會卡到逾時，
        # 其他視窗的縮圖都出不來
        for collapsed in (True, False):
            with self.subTest(collapsed=collapsed), tempfile.TemporaryDirectory() as temp:
                api = self._make_api(temp)
                with patch("huiji.api.webview.create_window", return_value=_FakeWindow(hwnd=200)) as create_win, \
                        patch.object(floating, "configure_floating_window", return_value=("right", "top")), \
                        patch.object(api, "start_meter"):
                    api.show_mini(collapsed=collapsed, stay_open=True)
                self.assertEqual(create_win.call_args.args[0], "")

    def test_expand_and_drag_save_dot_position(self):
        with tempfile.TemporaryDirectory() as temp:
            api = self._make_api(temp)
            fake_mini = _FakeWindow(hwnd=200)
            api._mini = fake_mini
            api._mini_expanded = False
            api._mini_anchor = "right"
            api._mini_v_anchor = "top"
            rect = [1840, 120, floating.DOT_SIZE, floating.DOT_SIZE]

            def fake_set_bounds(_hwnd, x, y, w, h, topmost=True, expanded=False):
                rect[:] = [x, y, w, h]

            def fake_move(_hwnd, x, y):
                rect[0], rect[1] = x, y

            with patch.object(floating, "dpi_scale", return_value=1.0), \
                    patch.object(floating, "window_rect", side_effect=lambda _h: tuple(rect)), \
                    patch.object(floating, "monitor_work_area", return_value=(0, 0, 1920, 1040)), \
                    patch.object(floating, "set_bounds", side_effect=fake_set_bounds), \
                    patch.object(floating, "move_window", side_effect=fake_move), \
                    patch.object(floating, "apply_shape"), \
                    patch.object(floating, "set_border_color"), \
                    patch.object(api, "start_meter") as start_meter, \
                    patch.object(config, "save") as save_cfg:
                res = api.set_mini_expanded(True, 300, 320)
                self.assertEqual(res, {"expanded": True, "anchor": "right", "v_anchor": "top"})
                # 圓點在右上：卡片的右上角對齊圓點的右上角往左下長
                self.assertEqual(rect, [1592, 120, 300, 320])
                self.assertEqual(api._settings.float_pos, [1840, 120])
                start_meter.assert_called_once()

                with patch.object(floating, "cursor_pos", side_effect=[(1600, 150), (200, 350)]):
                    api.mini_drag_begin()
                    api.mini_drag_move()
                res2 = api.mini_drag_end()
                self.assertEqual(res2["anchor"], "left")
                self.assertEqual(rect[0], 192)
                self.assertEqual(rect[1], 320)
                self.assertEqual(api._settings.float_pos, [192, 320])
                self.assertTrue(save_cfg.called)

    def test_stop_recording_keeps_persistent_float_open(self):
        with tempfile.TemporaryDirectory() as temp:
            api = self._make_api(temp)
            fake_mini = _FakeWindow(hwnd=200)
            api._mini = fake_mini
            api._mini_stay_open = True
            meeting = api._store.create(mode="both")
            rec = Mock()
            rec.paused = False
            rec.stop.return_value = 12.5
            api._recorder = rec
            api._recording_id = meeting["id"]

            api.stop_recording(process=False)
            self.assertIs(api._mini, fake_mini)
            fake_mini.destroy.assert_not_called()

    def test_stop_recording_closes_non_persistent_mini(self):
        with tempfile.TemporaryDirectory() as temp:
            api = self._make_api(temp)
            fake_mini = _FakeWindow(hwnd=200)
            api._mini = fake_mini
            api._mini_stay_open = False
            meeting = api._store.create(mode="both")
            rec = Mock()
            rec.paused = False
            rec.stop.return_value = 12.5
            api._recorder = rec
            api._recording_id = meeting["id"]

            with patch.object(floating, "window_rect", return_value=(1500, 120, 328, 256)), \
                    patch.object(floating, "dpi_scale", return_value=1.0), \
                    patch.object(config, "save"):
                api.stop_recording(process=False)
            self.assertIsNone(api._mini)
            fake_mini.destroy.assert_called_once()
            api._window.restore.assert_called_once()

    def test_state_reasserts_topmost_when_foreground_changes(self):
        with tempfile.TemporaryDirectory() as temp:
            api = self._make_api(temp)
            api._mini = _FakeWindow(hwnd=200)
            with patch.object(floating, "foreground_hwnd", return_value=999), \
                    patch.object(floating, "ensure_topmost") as ensure, \
                    patch("huiji.api.screen.describe", return_value="螢幕 1"):
                st1 = api.state()
                st2 = api.state()
            ensure.assert_called_once_with(200)
            self.assertTrue(st1["mini"])
            self.assertEqual(st2["screen_source_name"], "螢幕 1")

    def test_append_recording_note_stamps_elapsed_time(self):
        with tempfile.TemporaryDirectory() as temp:
            api = self._make_api(temp)
            meeting = api._store.create(mode="both")
            rec = Mock()
            rec.elapsed.return_value = 125.0
            api._recorder = rec
            api._recording_id = meeting["id"]
            out1 = api.append_recording_note("確認預算")
            rec.elapsed.return_value = 200.0
            out2 = api.append_recording_note("下週交付")
            self.assertEqual(out1, "[02:05] 確認預算")
            self.assertEqual(out2, "[02:05] 確認預算\n[03:20] 下週交付")


class ProjectsTests(unittest.TestCase):
    def _make_api(self, temp: str) -> Api:
        settings = config.Settings(data_dir=str(Path(temp) / "data"))
        with patch.object(config, "APP_DIR", Path(temp) / "app"), \
                patch.object(config, "load", return_value=settings):
            api = Api()
        api._attach(_FakeWindow(hwnd=100), "http://127.0.0.1:9999/")
        return api

    def test_projects_created_in_same_millisecond_get_distinct_ids(self):
        with tempfile.TemporaryDirectory() as temp:
            api = self._make_api(temp)
            with patch.object(config, "save"):
                api.save_project({"name": "甲", "dir": str(Path(temp) / "a")})
                res = api.save_project({"name": "乙", "dir": str(Path(temp) / "b")})
            ids = [p["id"] for p in res["projects"]]
            self.assertEqual(len(set(ids)), 2)

    def test_default_save_dir_and_projects_crud_and_filtering(self):
        with tempfile.TemporaryDirectory() as temp:
            api = self._make_api(temp)
            custom_default = Path(temp) / "my_meetings"
            proj_dir = Path(temp) / "client_a"

            with patch.object(config, "save"):
                res = api.set_default_save_dir(str(custom_default))
                self.assertEqual(Path(res["default_save_dir"]), custom_default)
                self.assertTrue(custom_default.is_dir())

                res = api.save_project({"name": "客戶 A", "dir": str(proj_dir), "color": "#7f9cf5", "set_active": True})
                self.assertEqual(len(res["projects"]), 1)
                pid = res["projects"][0]["id"]
                self.assertEqual(res["active_project"], pid)
                self.assertTrue(proj_dir.is_dir())

                # 未指定路徑的專案自動在預設資料夾下建立同名子資料夾
                res2 = api.save_project({"name": "產品週會", "dir": "", "color": "#6db2a1"})
                p2 = res2["projects"][1]
                self.assertEqual(Path(p2["dir"]), custom_default / "產品週會")

                # 建立兩場會議：一場在預設、一場在客戶 A
                m_def = api._store.create(title="一般討論", parent=custom_default)
                m_proj = api._store.create(title="客戶對齊", parent=proj_dir, project=pid, project_name="客戶 A")

                all_m = api.list_meetings()
                self.assertEqual({m["id"] for m in all_m}, {m_def["id"], m_proj["id"]})
                only_proj = api.list_meetings(project=pid)
                self.assertEqual([m["id"] for m in only_proj], [m_proj["id"]])
                self.assertEqual(only_proj[0]["project_label"], "客戶 A")
                only_def = api.list_meetings(project="__default__")
                self.assertEqual([m["id"] for m in only_def], [m_def["id"]])

                # 把一般討論移到「產品週會」專案資料夾
                api.move_meeting_project(m_def["id"], p2["id"])
                moved_folder = api._store.folder(m_def["id"])
                self.assertEqual(moved_folder.parent.resolve(), (custom_default / "產品週會").resolve())
                self.assertEqual([m["id"] for m in api.list_meetings(project=p2["id"])], [m_def["id"]])

                # 刪除專案不會刪掉會議資料夾
                api.delete_project(pid)
                self.assertTrue(api._store.folder(m_proj["id"]).exists())


if __name__ == "__main__":
    unittest.main()
