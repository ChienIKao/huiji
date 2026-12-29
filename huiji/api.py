"""介面呼叫的 API（pywebview js_api）：每個公開方法都可以從 JS 以 pywebview.api.xxx() 呼叫"""
from __future__ import annotations

import json
import os
import re
import shutil
import threading
import urllib.request
import uuid
import webbrowser
from dataclasses import asdict
from pathlib import Path

import webview

from . import __version__, config, floating, notes, recorder, screen, transcribe
from .jobs import Jobs
from .store import INVALID as INVALID_NAME, Store


class Api:
    def __init__(self):
        self._settings = config.load()
        self._store = Store(
            self._settings.meetings_dir, self._settings.trash_dir, self._settings.library_file,
            extra_roots=self._project_roots,
        )
        self._jobs = Jobs(self._store, lambda: self._settings)
        self._recorder: recorder.Recorder | None = None
        self._screen: screen.ScreenRecorder | None = None
        self._recording_id: str | None = None
        self._meter: recorder.LevelMonitor | None = None
        self._meter_lock = threading.Lock()
        self._window = None
        self._mini = None
        self._mini_expanded = False
        self._mini_anchor = "right"
        self._mini_v_anchor = "top"
        self._mini_stay_open = False
        self._mini_auto = False
        self._mini_drag: tuple[int, int, int, int] | None = None
        self._last_fg = 0
        self._closing = False
        self._cached_screen_source: dict | None = None
        self._cached_screen_name = ""
        self._url = ""
        pending = self._store.recover()
        # 上次沒改成的資料夾名稱（例如當時檔案正在播放）趁啟動時補改
        self._store.rename_all(skip=set(pending))
        for mid in pending:
            self._jobs.enqueue(mid)

    def _project_roots(self) -> list[Path]:
        roots = [self._settings.resolved_default_save_dir]
        for p in self._settings.projects:
            d = str(p.get("dir", "")).strip()
            if d:
                roots.append(Path(d))
        return roots

    def _attach(self, window, url: str = "") -> None:
        self._window = window
        self._url = url

    def _folder(self, mid: str) -> Path:
        return self._store.folder(mid)

    def _subtitles(self, mid: str) -> str:
        """影片播放時的 CC 字幕，依目前的逐字稿產生"""
        m = self._store.load(mid)
        segs = self._store.read_json(mid, "transcript.json") or []
        subs = transcribe.subtitle_segments(self._settings, self._store.folder(mid), segs,
                                            edited=bool(m.get("transcript_edited")))
        return transcribe.to_vtt(subs)

    def _screen_source_name(self) -> str:
        src = self._settings.screen_source
        if src != self._cached_screen_source:
            self._cached_screen_source = dict(src) if isinstance(src, dict) else None
            self._cached_screen_name = screen.describe(src)
        return self._cached_screen_name

    # ---- 狀態（介面每 0.5 秒輪詢） ----
    def state(self) -> dict:
        if self._mini:
            mini_hwnd = floating.hwnd_of(self._mini)
            if mini_hwnd:
                fg = floating.foreground_hwnd()
                if fg and fg != mini_hwnd and fg != self._last_fg:
                    self._last_fg = fg
                    floating.ensure_topmost(mini_hwnd)
        rec = None
        if self._recorder:
            try:
                cur_m = self._store.load(self._recording_id)
            except (KeyError, OSError, ValueError):
                cur_m = {}
            proj = self._settings.project_by_id(cur_m.get("project", ""))
            rec = {"id": self._recording_id, "elapsed": self._recorder.elapsed(),
                   "paused": self._recorder.paused, "levels": self._recorder.levels(),
                   "enabled": self._recorder.enabled(),
                   "screen": bool(self._screen), "screen_name": getattr(self, "_screen_name", ""),
                   "screen_ok": not self._screen or self._recorder.paused or self._screen.running(),
                   "project": cur_m.get("project", ""),
                   "project_name": (proj["name"] if proj else cur_m.get("project_name", "")),
                   "bookmarks_count": len(cur_m.get("bookmarks") or []),
                   "user_notes": cur_m.get("user_notes", "")}
        meter = self._meter.levels() if self._meter else None
        return {"recording": rec, "job": self._jobs.current, "meter": meter,
                "mini": self._mini is not None, "mini_expanded": self._mini_expanded,
                "mini_anchor": self._mini_anchor, "mini_v_anchor": self._mini_v_anchor,
                "screen_source_name": self._screen_source_name(), "screen_source": self._settings.screen_source,
                "projects": self._settings.projects, "active_project": self._settings.active_project,
                "default_save_dir": str(self._settings.resolved_default_save_dir)}

    # ---- 會議列表 ----
    def list_meetings(self, query: str = "", project: str = "") -> list[dict]:
        meetings = self._store.list()
        if query.strip():
            hits = set(self._store.search(query.strip()))
            meetings = [m for m in meetings if m["id"] in hits]
        proj_map = {p.get("id", ""): p for p in self._settings.projects}
        for m in meetings:
            pid = m.get("project", "")
            proj = proj_map.get(pid)
            m["project_label"] = proj["name"] if proj else m.get("project_name", "")
            m["project_color"] = proj.get("color", "") if proj else ""
            n = self._store.read_json(m["id"], "notes.json")
            m["review_count"] = len(n.get("reviewItems", [])) if n else 0
        if project == "__default__":
            meetings = [m for m in meetings if not m.get("project")]
        elif project:
            meetings = [m for m in meetings if m.get("project") == project]
        return meetings

    def get_meeting(self, mid: str) -> dict:
        video = self._video_file(mid)
        return {
            "meeting": self._store.load(mid),
            "transcript": self._store.read_json(mid, "transcript.json"),
            "notes": self._store.read_json(mid, "notes.json"),
            "has_audio": (self._store.folder(mid) / "audio.m4a").exists(),
            "video": video.name if video else None,
        }

    def _video_file(self, mid: str) -> Path | None:
        """可以在介面播放的影片：自己錄的 recording.mp4，或匯入的 mp4／mov／webm"""
        folder = self._store.folder(mid)
        if (folder / "recording.mp4").exists():
            return folder / "recording.mp4"
        return next((p for p in folder.glob("source.*") if p.suffix in (".mp4", ".m4v", ".mov", ".webm")), None)

    def update_meeting(self, mid: str, fields: dict) -> dict:
        allowed = {k: v for k, v in fields.items() if k in ("title", "template", "user_notes", "speakers")}
        if "title" in allowed:
            allowed["title_locked"] = True
        meeting = self._store.update(mid, **allowed)
        if "title" in allowed and mid != self._recording_id and mid != self._jobs.current:
            self._store.rename_folder(mid)
        if "speakers" in allowed:
            segments = self._store.read_json(mid, "transcript.json")
            if segments:
                (self._store.folder(mid) / "transcript.srt").write_text(
                    transcribe.to_srt(segments, meeting["speakers"]), encoding="utf-8")
        return meeting

    def save_notes(self, mid: str, data: dict) -> None:
        self._store.write_json(mid, "notes.json", data)

    def save_transcript(self, mid: str, segments: list[dict]) -> None:
        """使用者修改過的逐字稿（改錯字、改某一句的說話者）"""
        clean = [{"start": float(x["start"]), "end": float(x["end"]), "speaker": x.get("speaker") or None,
                  "text": str(x["text"]).strip()} for x in segments if str(x.get("text", "")).strip()]
        self._store.write_json(mid, "transcript.json", clean)
        meeting = self._store.update(mid, transcript_edited=True)
        (self._store.folder(mid) / "transcript.srt").write_text(
            transcribe.to_srt(clean, meeting["speakers"]), encoding="utf-8")

    def templates(self) -> list[dict]:
        return [{"id": k, "name": v["name"], "description": v["description"]} for k, v in notes.TEMPLATES.items()]

    # ---- 錄音 ----
    def start_recording(self, mode: str = "both", record_screen: bool = False,
                        parent: str = "", project: str | None = None) -> dict:
        if self._recorder:
            raise RuntimeError("已經在錄音了")
        self.stop_meter()
        s = self._settings
        pid = s.active_project if project is None else ("" if project == "__default__" else project)
        proj = s.project_by_id(pid)
        if pid and not proj:
            pid = ""
        if parent:
            target_parent = Path(parent)
            if not target_parent.is_dir():
                raise RuntimeError(f"找不到資料夾：{parent}")
        else:
            target_parent = s.save_dir_for(pid)
        meeting = self._store.create(
            mode=mode, parent=target_parent,
            project=pid, project_name=proj["name"] if proj else "",
        )
        folder = self._store.folder(meeting["id"])
        rec = recorder.Recorder(folder, mode, s.mic_device, s.loopback_device)
        scr = None
        try:
            if record_screen:
                scr = screen.ScreenRecorder(s.ffmpeg_exe, folder, s.screen_source, s.screen_fps)
            rec.start()
            if scr:
                scr.start_segment(rec.elapsed())
        except Exception:
            if rec.started_at:
                rec.stop()
            shutil.rmtree(folder, ignore_errors=True)
            raise
        self._recorder, self._screen, self._recording_id = rec, scr, meeting["id"]
        self._screen_name = screen.describe(s.screen_source) if scr else ""
        if scr:
            meeting = self._store.update(meeting["id"], video_segments=scr.segments)
        return meeting

    def pause_recording(self) -> None:
        if self._recorder:
            self._recorder.pause()
            if self._screen:
                self._screen.stop_segment(self._recorder.elapsed())
                self._store.update(self._recording_id, video_segments=self._screen.segments)

    def resume_recording(self) -> None:
        if self._recorder:
            if self._screen:
                self._screen.start_segment(self._recorder.elapsed())
                self._store.update(self._recording_id, video_segments=self._screen.segments)
            self._recorder.resume()

    def set_audio_enabled(self, kind: str, on: bool) -> dict:
        """錄音中打開／關掉麥克風（mic）或系統音（system）"""
        if not self._recorder:
            return {}
        self._recorder.set_enabled(kind, bool(on))
        return self._recorder.enabled()

    def add_bookmark(self, label: str = "") -> float:
        if not self._recorder:
            return 0
        t = self._recorder.elapsed()
        m = self._store.load(self._recording_id)
        self._store.update(self._recording_id, bookmarks=m["bookmarks"] + [{"time": t, "label": label}])
        return t

    def append_recording_note(self, text: str) -> str:
        """在懸浮卡片快速記一行帶時間戳的筆記"""
        if not self._recorder:
            return ""
        clean = str(text or "").strip()
        if not clean:
            return ""
        t = int(max(0, self._recorder.elapsed()))
        h, rem = divmod(t, 3600)
        mm, ss = divmod(rem, 60)
        stamp = f"{h}:{mm:02d}:{ss:02d}" if h else f"{mm:02d}:{ss:02d}"
        m = self._store.load(self._recording_id)
        prev = (m.get("user_notes") or "").rstrip()
        line = f"[{stamp}] {clean}"
        updated = f"{prev}\n{line}" if prev else line
        self._store.update(self._recording_id, user_notes=updated)
        return updated

    def stop_recording(self, process: bool = True) -> str | None:
        if not self._recorder:
            return None
        rec, scr, mid = self._recorder, self._screen, self._recording_id
        self._recorder, self._screen, self._recording_id = None, None, None
        if scr:
            if not rec.paused:
                scr.stop_segment(rec.elapsed())
            self._store.update(mid, video_segments=scr.segments)
        duration = rec.stop()
        self._store.update(mid, status="recorded", duration=duration)
        if process:
            self._jobs.enqueue(mid)
        if self._mini and not self._mini_stay_open:
            self.close_mini()
        return mid

    # ---- 錄音前的音量條 ----
    def start_meter(self) -> None:
        with self._meter_lock:
            if self._meter or self._recorder:
                return
            m = recorder.LevelMonitor(self._settings.mic_device, self._settings.loopback_device)
            try:
                m.start()
            except Exception:  # noqa: BLE001  音量條失敗不影響其他功能
                m.stop()
                return
            self._meter = m

    def stop_meter(self) -> None:
        with self._meter_lock:
            if self._meter:
                self._meter.stop()
                self._meter = None

    # ---- 錄影來源 ----
    def screen_sources(self) -> dict:
        return screen.list_sources()

    def source_thumbnail(self, source: dict, max_width: int = 480) -> str | None:
        try:
            return screen.thumbnail(source, max_width)
        except Exception:  # noqa: BLE001  視窗剛好關掉之類的
            return None

    def set_screen_source(self, source: dict) -> str:
        keep = {k: source[k] for k in ("kind", "index", "hwnd", "title", "exe") if k in source}
        self.save_settings({"screen_source": keep})
        return screen.describe(keep)

    # ---- 懸浮球／小視窗 ----
    def show_float(self) -> None:
        self.show_mini(collapsed=True, stay_open=True, auto=False)

    def show_mini(self, collapsed: bool = False, stay_open: bool = False, auto: bool = False) -> None:
        if not self._url:
            return
        if self._mini:
            self._mini_stay_open = self._mini_stay_open or stay_open
            if not auto:
                self._mini_auto = False
            w, h = floating.REC_CARD_SIZE if self._recorder else floating.IDLE_CARD_SIZE
            self.set_mini_expanded(not collapsed, w, h)
            if self._window and not auto:
                self._window.minimize()
            return

        self._mini_expanded = not collapsed
        self._mini_stay_open = stay_open
        self._mini_auto = auto
        self._mini_drag = None
        self._last_fg = 0
        if collapsed:
            width, height = floating.DOT_SIZE, floating.DOT_SIZE
        else:
            width, height = floating.REC_CARD_SIZE if self._recorder else floating.IDLE_CARD_SIZE
        url = f"{self._url}?mini=1&collapsed={'1' if collapsed else '0'}"
        # 先以 hidden=True 建立，在 UI 執行緒套好不佔工作列、圓形裁切與正確位置後再顯示，避免閃爍
        # 標題留空：Chrome 的分享清單只列有標題的視窗，列出不讓人擷取的懸浮球會卡住其他視窗的縮圖
        mini = webview.create_window(
            "", url, js_api=self, width=width, height=height,
            min_size=(48, 48), x=0, y=0, hidden=True, resizable=False, frameless=True,
            shadow=False, easy_drag=False, on_top=True, background_color="#212226",
        )
        self._mini = mini

        def on_closed():
            if self._mini is mini:
                self._mini = None
                self._mini_drag = None
                self._mini_auto = False

        mini.events.resized += lambda *_: floating.sync_region(mini, expanded=self._mini_expanded)
        mini.events.closed += on_closed
        self._mini_anchor, self._mini_v_anchor = floating.configure_floating_window(
            mini,
            exclude_capture=self._settings.float_exclude_capture,
            saved_pos=self._settings.float_pos,
            expanded=self._mini_expanded,
            logical_size=(width, height),
            show=True,
        )
        if self._mini_expanded and not self._recorder:
            self.start_meter()
        if self._window and not auto:
            self._window.minimize()

    def _save_mini_pos(self) -> None:
        if not self._mini:
            return
        hwnd = floating.hwnd_of(self._mini)
        if not hwnd:
            return
        x, y, w, h = floating.window_rect(hwnd)
        if self._mini_expanded:
            dot_px = int(round(floating.DOT_SIZE * floating.dpi_scale(hwnd)))
            dot_x = (x + w - dot_px) if self._mini_anchor == "right" else x
            dot_y = (y + h - dot_px) if self._mini_v_anchor == "bottom" else y
        else:
            dot_x, dot_y = x, y
        pos = [int(dot_x), int(dot_y)]
        if self._settings.float_pos != pos:
            self._settings.float_pos = pos
            config.save(self._settings)

    def set_mini_expanded(self, expanded: bool, width: int | None = None, height: int | None = None) -> dict:
        if not self._mini:
            return {"expanded": False, "anchor": self._mini_anchor, "v_anchor": self._mini_v_anchor}
        hwnd = floating.hwnd_of(self._mini)
        if not hwnd:
            self._mini_expanded = bool(expanded)
            return {"expanded": self._mini_expanded, "anchor": self._mini_anchor, "v_anchor": self._mini_v_anchor}
        scale = floating.dpi_scale(hwnd)
        if expanded:
            def_w, def_h = floating.REC_CARD_SIZE if self._recorder else floating.IDLE_CARD_SIZE
            lw = int(width) if width else def_w
            lh = int(height) if height else def_h
        else:
            lw, lh = floating.DOT_SIZE, floating.DOT_SIZE
        tw, th = int(round(lw * scale)), int(round(lh * scale))
        cur = floating.window_rect(hwnd)
        work = floating.monitor_work_area(hwnd=hwnd)
        expanding = bool(expanded and not self._mini_expanded)
        nx, ny, anchor, v_anchor = floating.compute_resize(
            cur, tw, th, work, self._mini_anchor, expanding=expanding, v_anchor=self._mini_v_anchor,
        )
        self._mini_expanded = bool(expanded)
        self._mini_anchor = anchor
        self._mini_v_anchor = v_anchor
        floating.set_bounds(hwnd, nx, ny, tw, th, topmost=True, expanded=self._mini_expanded)
        # 錄音中展開的卡片用紅色邊框提醒（Windows 11）
        floating.set_border_color(hwnd, (240, 93, 84) if self._mini_expanded and self._recorder else None)
        if expanded and not self._recorder:
            self.start_meter()
        elif not expanded and not self._recorder:
            self.stop_meter()
        self._save_mini_pos()
        return {"expanded": self._mini_expanded, "anchor": self._mini_anchor, "v_anchor": self._mini_v_anchor}

    def mini_drag_begin(self) -> None:
        if not self._mini:
            return
        hwnd = floating.hwnd_of(self._mini)
        if not hwnd:
            return
        cx, cy = floating.cursor_pos()
        wx, wy, _w, _h = floating.window_rect(hwnd)
        self._mini_drag = (cx, cy, wx, wy)

    def mini_drag_move(self) -> None:
        if not self._mini or not self._mini_drag:
            return
        hwnd = floating.hwnd_of(self._mini)
        if not hwnd:
            return
        cx0, cy0, wx0, wy0 = self._mini_drag
        cx, cy = floating.cursor_pos()
        floating.move_window(hwnd, wx0 + (cx - cx0), wy0 + (cy - cy0))

    def mini_drag_end(self) -> dict:
        self._mini_drag = None
        if not self._mini:
            return {"expanded": False, "anchor": self._mini_anchor, "v_anchor": self._mini_v_anchor}
        hwnd = floating.hwnd_of(self._mini)
        if hwnd:
            x, y, w, h = floating.window_rect(hwnd)
            work = floating.monitor_work_area(hwnd=hwnd)
            nx, ny = floating.clamp_rect(x, y, w, h, work)
            if (nx, ny) != (x, y):
                floating.move_window(hwnd, nx, ny)
            floating.apply_shape(hwnd, w, h, self._mini_expanded, floating.dpi_scale(hwnd))
            self._mini_anchor = "right" if (nx + w / 2) >= (work[0] + work[2]) / 2 else "left"
            self._mini_v_anchor = "bottom" if (ny + h / 2) >= (work[1] + work[3]) / 2 else "top"
            self._save_mini_pos()
        return {"expanded": self._mini_expanded, "anchor": self._mini_anchor, "v_anchor": self._mini_v_anchor}

    def close_mini(self, restore_main: bool = True) -> None:
        if self._mini:
            self._save_mini_pos()
        mini, self._mini = self._mini, None
        self._mini_drag = None
        self._mini_auto = False
        self._mini_stay_open = False
        if mini:
            mini.destroy()
            if restore_main and self._window:
                self._window.restore()
                self._window.show()

    # ---- 存放位置與專案資料夾 ----
    def default_record_dir(self) -> str:
        return str(self._settings.resolved_default_save_dir)

    def get_projects(self) -> dict:
        return {
            "projects": list(self._settings.projects),
            "active_project": self._settings.active_project,
            "default_save_dir": str(self._settings.resolved_default_save_dir),
            "custom_default_save_dir": self._settings.default_save_dir,
        }

    def set_default_save_dir(self, path: str = "") -> dict:
        clean = str(path or "").strip()
        if clean:
            Path(clean).mkdir(parents=True, exist_ok=True)
        self._settings.default_save_dir = clean
        config.save(self._settings)
        return self.get_projects()

    def set_active_project(self, project_id: str = "") -> dict:
        pid = "" if project_id in ("", "__default__") else str(project_id)
        if pid and not self._settings.project_by_id(pid):
            raise RuntimeError("找不到這個專案")
        self._settings.active_project = pid
        config.save(self._settings)
        return self.get_projects()

    def save_project(self, data: dict) -> dict:
        name = str(data.get("name", "")).strip()
        if not name:
            raise RuntimeError("請輸入專案名稱")
        safe = INVALID_NAME.sub(" ", name).strip().rstrip(". ")[:60].strip() or "project"
        raw_dir = str(data.get("dir", "")).strip()
        folder = Path(raw_dir) if raw_dir else (self._settings.resolved_default_save_dir / safe)
        folder.mkdir(parents=True, exist_ok=True)
        color = str(data.get("color", "")).strip() or "#6db2a1"
        pid = str(data.get("id", "")).strip()
        projects = [dict(p) for p in self._settings.projects]
        if pid:
            found = False
            for p in projects:
                if p.get("id") == pid:
                    p.update({"name": name, "dir": str(folder), "color": color})
                    found = True
                    break
            if not found:
                projects.append({"id": pid, "name": name, "dir": str(folder), "color": color})
        else:
            pid = f"p-{uuid.uuid4().hex[:12]}"
            projects.append({"id": pid, "name": name, "dir": str(folder), "color": color})
        self._settings.projects = projects
        if data.get("set_active"):
            self._settings.active_project = pid
        config.save(self._settings)
        return self.get_projects()

    def delete_project(self, project_id: str) -> dict:
        self._settings.projects = [p for p in self._settings.projects if p.get("id") != project_id]
        if self._settings.active_project == project_id:
            self._settings.active_project = ""
        config.save(self._settings)
        return self.get_projects()

    def move_meeting_project(self, mid: str, project_id: str = "") -> dict:
        if mid == self._recording_id:
            raise RuntimeError("錄音中的會議不能移動")
        if mid == self._jobs.current:
            raise RuntimeError("正在處理中的會議不能移動")
        pid = "" if project_id in ("", "__default__") else str(project_id)
        proj = self._settings.project_by_id(pid)
        if pid and not proj:
            raise RuntimeError("找不到這個專案")
        target_parent = self._settings.save_dir_for(pid)
        return self._store.move_folder(mid, target_parent, project=pid, project_name=proj["name"] if proj else "")

    def open_path(self, path: str) -> None:
        p = Path(path)
        p.mkdir(parents=True, exist_ok=True)
        os.startfile(str(p))  # noqa: S606

    def pick_folder(self, start: str = "") -> str | None:
        r = self._window.create_file_dialog(webview.FileDialog.FOLDER,
                                            directory=start or str(self._settings.resolved_default_save_dir))
        if not r:
            return None
        return r if isinstance(r, str) else r[0]

    # ---- 新版本 ----
    def check_update(self) -> dict | None:
        if not self._settings.check_updates:
            return None
        try:
            req = urllib.request.Request("https://api.github.com/repos/ChienIKao/huiji/releases/latest",
                                         headers={"Accept": "application/vnd.github+json", "User-Agent": "Huiji"})
            with urllib.request.urlopen(req, timeout=5) as r:
                data = json.load(r)
        except (OSError, ValueError):
            return None
        latest = data.get("tag_name", "").lstrip("v")

        def ver(v: str) -> tuple:
            return tuple(int(x) for x in re.findall(r"\d+", v)[:3])

        if latest and ver(latest) > ver(__version__):
            return {"version": latest, "url": data.get("html_url", "")}
        return None

    def open_url(self, url: str) -> None:
        if url.startswith("https://github.com/ChienIKao/huiji"):
            webbrowser.open(url)

    # ---- 匯入 ----
    def import_files(self) -> list[str]:
        exts = ";".join("*" + e for e in sorted(transcribe.AUDIO_EXTS))
        paths = self._window.create_file_dialog(webview.FileDialog.OPEN, allow_multiple=True,
                                                file_types=(f"音訊與影片 ({exts})", "所有檔案 (*.*)"))
        ids = []
        pid = self._settings.active_project
        proj = self._settings.project_by_id(pid)
        if pid and not proj:
            pid = ""
        target_parent = self._settings.save_dir_for(pid)
        for p in paths or []:
            src = Path(p)
            meeting = self._store.create(
                title=src.stem, source="import", parent=target_parent,
                project=pid, project_name=proj["name"] if proj else "",
            )
            shutil.copy2(src, self._store.folder(meeting["id"]) / ("source" + src.suffix.lower()))
            self._jobs.enqueue(meeting["id"])
            ids.append(meeting["id"])
        return ids

    # ---- 處理 ----
    def retranscribe(self, mid: str) -> None:
        self._jobs.enqueue(mid, retranscribe=True)

    def regenerate_notes(self, mid: str) -> None:
        self._jobs.enqueue(mid, renotes=True)

    def process(self, mid: str) -> None:
        self._jobs.enqueue(mid)

    def cancel(self, mid: str) -> None:
        self._jobs.cancel(mid)

    def answer_review(self, mid: str, answers: list[dict], confirmed: list[str] | None = None) -> None:
        self._jobs.revise(mid, answers, confirmed)

    # ---- 匯出 ----
    def export(self, mid: str, kind: str) -> str | None:
        data = self.get_meeting(mid)
        m, segs = data["meeting"], data["transcript"] or []
        safe = "".join(c for c in m["title"] if c not in '\\/:*?"<>|').strip() or mid
        if kind in ("audio", "video"):
            src = self._store.folder(mid) / "audio.m4a" if kind == "audio" else self._video_file(mid)
            target = self._save_dialog(f"{safe}{src.suffix}")
            if target:
                shutil.copy2(src, target)
            return target
        if kind in ("srt", "srt_plain"):
            subs = transcribe.subtitle_segments(self._settings, self._store.folder(mid), segs,
                                                edited=bool(m.get("transcript_edited")))
            content = transcribe.to_srt(subs, m["speakers"], with_speaker=kind == "srt")
            name = f"{safe}.srt"
        elif kind == "transcript":
            content, name = notes.to_markdown(m, None, segs, True), f"{safe} 逐字稿.md"
        else:
            content, name = notes.to_markdown(m, data["notes"], segs, kind == "all"), f"{safe}.md"
        target = self._save_dialog(name)
        if target:
            Path(target).write_text(content, encoding="utf-8")
        return target

    def markdown(self, mid: str, include_transcript: bool = False) -> str:
        data = self.get_meeting(mid)
        return notes.to_markdown(data["meeting"], data["notes"], data["transcript"], include_transcript)

    def _save_dialog(self, name: str) -> str | None:
        r = self._window.create_file_dialog(webview.FileDialog.SAVE, save_filename=name)
        if not r:
            return None
        return r if isinstance(r, str) else r[0]

    def open_data_dir(self) -> None:
        self._settings.meetings_dir.mkdir(parents=True, exist_ok=True)
        os.startfile(self._settings.data_dir)  # noqa: S606

    def meeting_folder(self, mid: str) -> str:
        return str(self._store.folder(mid))

    def open_folder(self, mid: str) -> None:
        os.startfile(self._store.folder(mid))  # noqa: S606

    # ---- 垃圾桶 ----
    def delete_meeting(self, mid: str) -> None:
        if mid == self._recording_id:
            raise RuntimeError("錄音中的會議不能刪除")
        self._jobs.cancel(mid)
        self._store.delete(mid)

    def trash(self) -> list[dict]:
        return self._store.trash_list()

    def restore_meeting(self, mid: str) -> None:
        self._store.restore(mid)

    def empty_trash(self) -> None:
        self._store.empty_trash()

    # ---- 設定 ----
    def get_settings(self) -> dict:
        return {"settings": asdict(self._settings), "devices": recorder.list_devices(), "version": __version__,
                "default_models": notes.default_models(), "claude_models": notes.CLAUDE_MODELS,
                "default_efforts": notes.default_efforts(), "efforts": notes.EFFORTS,
                "monitors": screen.list_monitors(), "screen_source_name": screen.describe(self._settings.screen_source),
                "backends": notes.available_backends()}

    def save_settings(self, data: dict) -> dict:
        old_dir = self._settings.data_dir
        old_exclude = self._settings.float_exclude_capture
        for k, v in data.items():
            if hasattr(self._settings, k):
                setattr(self._settings, k, v)
        config.save(self._settings)
        if self._settings.data_dir != old_dir:
            self._store = Store(
                self._settings.meetings_dir, self._settings.trash_dir, self._settings.library_file,
                extra_roots=self._project_roots,
            )
            self._jobs.store = self._store
        if self._settings.float_exclude_capture != old_exclude and self._mini:
            hwnd = floating.hwnd_of(self._mini)
            if hwnd:
                floating.set_capture_excluded(hwnd, self._settings.float_exclude_capture)
        return asdict(self._settings)

    def check_environment(self) -> dict:
        s = self._settings
        return {
            "whisper": Path(s.whisper_exe).exists(),
            "opencc": Path(s.opencc_exe).exists(),
            "ffmpeg": bool(shutil.which(s.ffmpeg_exe) or Path(s.ffmpeg_exe).exists()),
            **notes.available_backends(),
        }
