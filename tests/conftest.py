"""Shared fixtures: serve the app over HTTP and drive it with the locally installed Edge/Chrome.

APP_DIR  folder containing index.html to test (default: repo root)
BROWSER_CHANNEL  msedge (default) or chrome
"""
import functools
import http.server
import json
import os
import threading
from pathlib import Path

import pytest
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
APP_DIR = Path(os.environ.get("APP_DIR", ROOT))
KEY = "soloVirtus1"


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


@pytest.fixture(scope="session")
def base_url():
    handler = functools.partial(QuietHandler, directory=str(APP_DIR))
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_port}/index.html"
    server.shutdown()


@pytest.fixture(scope="session")
def browser():
    with sync_playwright() as p:
        b = p.chromium.launch(channel=os.environ.get("BROWSER_CHANNEL", "msedge"))
        yield b
        b.close()


@pytest.fixture
def page(browser, base_url):
    """Fresh profile (empty storage) per test. Dialogs are auto-accepted and recorded in page.dialogs."""
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, accept_downloads=True)
    pg = ctx.new_page()
    pg.errors = []
    pg.dialogs = []
    pg.on("pageerror", lambda e: pg.errors.append(str(e)))

    def on_dialog(d):
        pg.dialogs.append(d.message)
        d.accept()

    pg.on("dialog", on_dialog)
    pg.goto(base_url)
    yield pg
    ctx.close()


# ---- helpers ----

def go(page, tab):
    page.click(f"#nav button:text-is('{tab}')")


def set_date(page, date):
    page.fill("#date", date)


def commit(locator, value):
    """Fill an input and fire its change event (the app re-renders on change)."""
    locator.fill(value)
    locator.dispatch_event("change")


def stored(page):
    return json.loads(page.evaluate(f"localStorage.getItem('{KEY}')") or "null")


def seed(page, data):
    """Replace stored data and reload the app."""
    page.evaluate(f"d => localStorage.setItem('{KEY}', JSON.stringify(d))", data)
    page.reload()


def exercise(page, name):
    return page.locator(f"section:has(b:text-is('{name}'))")
