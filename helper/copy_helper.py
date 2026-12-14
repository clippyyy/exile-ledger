#!/usr/bin/python3 -I
"""Copy helper for Exile Ledger (Linux, X11 or XWayland).

When you press Ctrl+C over an item, the game puts the item's text on the
clipboard. This helper is told that the clipboard changed and, only if
Path of Exile 2 is the focused window, reads it once and passes it to the
local server. Anything that isn't an item is dropped here.

It never presses keys, and never reads the screen, the game's memory or
the game's files.
"""
import argparse
import json
import os
import select
import subprocess
import sys
import time
import urllib.request

WINDOW_CLASS = "steam_app_2694490"  # Path of Exile 2 on Steam
READ_TIMEOUT = 1.0
MAX_TEXT = 16 * 1024
QUIET = 0.3  # ignore other programs re-setting the clipboard after your key press


def post(port, data_dir, path, body=b""):
    with open(os.path.join(data_dir, "helper-token")) as f:
        token = f.read().strip()
    req = urllib.request.Request(
        f"http://127.0.0.1:{port}{path}", data=body, method="POST",
        headers={"Authorization": f"Bearer {token}", "Content-Type": "text/plain; charset=utf-8"})
    # An empty ProxyHandler keeps the token off any configured proxy.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(req, timeout=5) as r:
        return json.load(r)


def open_page(port, data_dir):
    for _ in range(50):
        try:
            code = post(port, data_dir, "/api/login-code")["code"]
            break
        except (OSError, ValueError):
            time.sleep(0.2)
    else:
        sys.exit("Exile Ledger isn't running. Start it with: exile-ledger")
    url = f"http://127.0.0.1:{port}/login?code={code}"
    try:
        subprocess.Popen(["xdg-open", url], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except OSError:
        print(f"Open this link in your browser within a minute: {url}", flush=True)


def set_totals(port, data_dir, pairs):
    totals = {}
    for p in pairs:
        key, _, value = p.partition("=")
        totals[key] = value if key == "name" else int(value)
    post(port, data_dir, "/api/totals", json.dumps(totals).encode())
    print("Saved.")


class Helper:
    def __init__(self, args):
        from Xlib import X, display
        from Xlib.ext import xfixes
        self.X, self.args = X, args
        try:
            self.d = display.Display()
        except Exception as err:
            sys.exit(f"Can't reach the X display: {err}")
        if not self.d.has_extension("XFIXES"):
            sys.exit("This X server lacks the XFIXES extension")
        self.d.xfixes_query_version()
        self.d.set_error_handler(lambda *_: None)  # windows may vanish mid-request
        self.root = self.d.screen().root
        atom = self.d.intern_atom
        self.CLIPBOARD, self.UTF8 = atom("CLIPBOARD"), atom("UTF8_STRING")
        self.ACTIVE, self.PROP = atom("_NET_ACTIVE_WINDOW"), atom("EXILE_LEDGER")
        self.win = self.root.create_window(0, 0, 1, 1, 0, X.CopyFromParent)
        self.d.xfixes_select_selection_input(
            self.win, self.CLIPBOARD, xfixes.XFixesSetSelectionOwnerNotifyMask)
        self.changed = self.d.extension_event.SetSelectionOwnerNotify  # (type, sub code)
        self.d.flush()

    def game_focused(self):
        p = self.root.get_full_property(self.ACTIVE, self.X.AnyPropertyType)
        if not p or not p.value or not p.value[0]:
            return False
        try:
            cls = self.d.create_resource_object("window", p.value[0]).get_wm_class()
        except Exception:
            return False
        return bool(cls) and self.args.window_class in cls

    def next_event(self, until=None):
        """The next X event, or None once `until` has passed."""
        while not self.d.pending_events():
            left = None if until is None else until - time.monotonic()
            if left is not None and left <= 0:
                return None
            select.select([self.d.fileno()], [], [], left)
        return self.d.next_event()

    def read_once(self):
        X = self.X
        self.win.convert_selection(self.CLIPBOARD, self.UTF8, self.PROP, X.CurrentTime)
        self.d.flush()
        until = time.monotonic() + READ_TIMEOUT
        while (e := self.next_event(until)) is not None:
            if e.type == X.SelectionNotify:
                break
        if e is None or e.property == X.NONE:
            return None
        p = self.win.get_full_property(self.PROP, X.AnyPropertyType, sizehint=MAX_TEXT)
        self.win.delete_property(self.PROP)
        if not p or not isinstance(p.value, (bytes, str)):
            return None
        return p.value.decode("utf-8", "replace") if isinstance(p.value, bytes) else p.value

    def run(self):
        print("Ready. In game, hover over an item and press Ctrl+C.", flush=True)
        last = -QUIET
        while True:
            e = self.next_event()
            if (e.type, getattr(e, "sub_code", None)) != self.changed or not self.game_focused():
                continue
            if time.monotonic() - last < QUIET:
                continue
            text = self.read_once()
            last = time.monotonic()
            if not text or len(text) > MAX_TEXT or not text.startswith("Item Class: "):
                continue
            try:
                post(self.args.port, self.args.data, "/api/item", text.encode())
            except (OSError, ValueError) as err:
                print(f"Could not pass the item on: {err}", flush=True)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", required=True)
    ap.add_argument("--port", type=int, required=True)
    ap.add_argument("--window-class", default=WINDOW_CLASS)
    ap.add_argument("--open", action="store_true", help="open the page and exit")
    ap.add_argument("--totals", nargs="+", metavar="NAME=NUMBER",
                    help="save numbers from your character sheet and exit")
    a = ap.parse_args()
    if a.totals:
        try:
            set_totals(a.port, a.data, a.totals)
        except (OSError, ValueError) as err:
            sys.exit(f"Could not save that: {err}")
    elif a.open:
        open_page(a.port, a.data)
    else:
        try:
            Helper(a).run()
        except KeyboardInterrupt:
            pass
