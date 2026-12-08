"""V1.1 stabilization: data safety and correctness fixes. Most of these fail on the original prototype."""
import json
import os
import struct
import zlib

import pytest

from conftest import KEY, commit, exercise, go, seed, set_date, stored

MON, NEXT_MON = "2030-01-07", "2030-01-14"
JSON_INPUT = "input[accept='application/json']"


def png(path, size, noise=True):
    """Write an RGB PNG (random noise compresses badly, so the resulting JPEG is large)."""
    row = lambda: b"\x00" + (os.urandom(size * 3) if noise else b"\x80" * size * 3)
    data = zlib.compress(b"".join(row() for _ in range(size)), 1)
    chunk = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d))
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0))
                     + chunk(b"IDAT", data) + chunk(b"IEND", b""))
    return str(path)


def upload_photo(page, file, expected_count):
    go(page, "Progress")
    page.set_input_files("input[accept='image/*']", file)
    page.wait_for_function(f"document.querySelectorAll('#view img').length >= {expected_count}")


def restore_file(page, tmp_path, data, name="b.json"):
    f = tmp_path / name
    f.write_text(data if isinstance(data, str) else json.dumps(data))
    go(page, "Settings")
    page.set_input_files(JSON_INPUT, str(f))


def log_meal(page, date=MON, n=0):
    set_date(page, date)
    go(page, "Nutrition")
    page.click(f"button:text-is('Log meal') >> nth={n}")


# ---- empty records ----

def test_viewing_dates_creates_no_records(page):
    for d in ["2030-01-01", "2030-01-02", MON]:
        set_date(page, d)
        for tab in ["Today", "Workout", "Nutrition", "Recovery", "Running"]:
            go(page, tab)
    log_meal(page)
    assert list(stored(page)["days"]) == [MON]


def test_existing_empty_records_hidden_from_history(page):
    seed(page, {"days": {"2030-01-01": {"sets": {}, "foods": [], "recovery": {}, "runs": []},
                         MON: {"sets": {}, "foods": [], "recovery": {}, "runs": [], "weight": 150}},
                "photos": [], "targets": {}})
    go(page, "Progress")
    text = page.inner_text("#view")
    assert MON in text and "2030-01-01" not in text
    assert "2030-01-01" in stored(page)["days"]  # hidden, not deleted


# ---- crash: gaps in logged sets ----

def test_gap_in_logged_sets_does_not_break_workout(page):
    set_date(page, MON)
    go(page, "Workout")
    b = exercise(page, "Bench press")
    b.locator("input[aria-label=Weight]").nth(1).fill("135")
    b.locator("input[aria-label='Reps or duration']").nth(1).fill("5")
    b.locator("input[type=checkbox]").nth(1).check()
    assert stored(page)["days"][MON]["sets"]["Bench press"][0] is None
    page.reload()
    set_date(page, NEXT_MON)
    go(page, "Workout")
    assert "Last logged: 135 × 5" in exercise(page, "Bench press").inner_text()
    assert page.errors == []


# ---- photos ----

def test_photo_stored_outside_localstorage_and_survives_reload(page, tmp_path):
    set_date(page, MON)
    upload_photo(page, png(tmp_path / "p.png", 64), 1)
    assert (stored(page) or {}).get("photos", []) == []
    page.reload()
    go(page, "Progress")
    page.wait_for_selector("#view img")
    assert page.locator("#view img").count() == 1


def test_many_large_photos_do_not_block_saving(page, tmp_path):
    set_date(page, MON)
    for i in range(12):  # ~12 x 0.5-1 MB data URLs: far beyond the localStorage quota
        upload_photo(page, png(tmp_path / f"p{i}.png", 900), i + 1)
    log_meal(page)
    assert not page.is_visible("#warn")
    page.reload()
    assert stored(page)["days"][MON]["foods"][0]["name"] == "Eggs, toast & oat shake"
    go(page, "Progress")
    page.wait_for_function("document.querySelectorAll('#view img').length === 12")


def test_legacy_photos_migrate_to_indexeddb(page):
    tiny = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
    seed(page, {"days": {}, "photos": [{"date": MON, "src": tiny}], "targets": {}})
    go(page, "Progress")
    page.wait_for_selector("#view img")
    page.wait_for_function(f"JSON.parse(localStorage.getItem('{KEY}')).photos.length === 0")
    page.reload()  # migration is idempotent: still exactly one photo
    go(page, "Progress")
    page.wait_for_selector("#view img")
    assert page.locator("#view img").count() == 1
    go(page, "Settings")
    with page.expect_download() as dl:
        page.click("button:text-is('Export all data')")
    assert json.loads(open(dl.value.path(), encoding="utf-8").read())["photos"][0]["src"] == tiny


def test_photo_delete(page, tmp_path):
    upload_photo(page, png(tmp_path / "p.png", 32), 1)
    page.click("#view button:text-is('Delete')")
    page.wait_for_function("document.querySelectorAll('#view img').length === 0")
    page.reload()
    go(page, "Progress")
    page.wait_for_timeout(300)
    assert page.locator("#view img").count() == 0


# ---- storage failures ----

def test_storage_failure_is_reported_and_records_exportable(page):
    page.evaluate("() => { Storage.prototype.setItem = () => { throw new DOMException('full', 'QuotaExceededError') } }")
    log_meal(page)
    assert page.is_visible("#warn")
    assert "NOT saved" in page.inner_text("#warn") and "full" in page.inner_text("#warn")
    with page.expect_download() as dl:
        page.click("#warn button:text-is('Export backup')")
    data = json.loads(open(dl.value.path(), encoding="utf-8").read())
    assert data["days"][MON]["foods"][0]["name"] == "Eggs, toast & oat shake"


def test_unreadable_saved_data_is_never_overwritten(page):
    page.evaluate(f"localStorage.setItem('{KEY}', '{{not json')")
    page.reload()
    assert page.is_visible("#warn") and "could not be read" in page.inner_text("#warn")
    log_meal(page)
    assert page.evaluate(f"localStorage.getItem('{KEY}')") == "{not json"
    with page.expect_download() as dl:
        page.click("#warn button:text-is('Download raw data')")
    assert open(dl.value.path(), encoding="utf-8").read() == "{not json"


# ---- restore ----

def test_malformed_backup_rejected_and_data_kept(page, tmp_path):
    log_meal(page)
    before = stored(page)
    for bad in ["{not json", {"foo": 1}, {"days": {MON: "x"}},
                {"days": {MON: {"foods": [{"name": "x", "cal": "<img src=x onerror=alert(1)>"}]}}},
                {"days": {MON: {"sets": {"Bench press": "nope"}}}}]:
        page.dialogs.clear()
        restore_file(page, tmp_path, bad)
        page.wait_for_function("true")
        page.wait_for_timeout(200)
        assert page.dialogs and page.dialogs[0].startswith("Backup not restored"), bad
        assert stored(page) == before


def test_restore_normalizes_types_and_skips_invalid_dates(page, tmp_path):
    restore_file(page, tmp_path, {"days": {MON: {"foods": [{"name": "<b>Oats</b>", "cal": "300", "protein": 10}],
                                                 "runs": [{"kind": "Run", "mins": "20", "miles": "2"}]},
                                           "": {"foods": [{"name": "orphan", "cal": 1, "protein": 1}]},
                                           "'); alert(1); ('": {}},
                                  "photos": [{"date": MON, "src": "javascript:alert(1)"}],
                                  "targets": {"cal": 2500}})
    page.wait_for_function(f"((JSON.parse(localStorage.getItem('{KEY}'))||{{}}).days||{{}})['{MON}']")
    s = stored(page)
    assert list(s["days"]) == [MON]
    assert s["days"][MON]["foods"][0]["cal"] == 300 and s["days"][MON]["runs"][0]["miles"] == 2
    assert any("3 invalid entries will be skipped" in d for d in page.dialogs)
    set_date(page, MON)
    go(page, "Nutrition")
    assert "<b>Oats</b>" in page.inner_text("#view")  # rendered as text, not HTML


def test_restore_is_undoable_and_keeps_photos(page, tmp_path):
    upload_photo(page, png(tmp_path / "p.png", 32), 1)
    log_meal(page)
    original = stored(page)
    restore_file(page, tmp_path, {"days": {NEXT_MON: {"foods": [], "runs": [], "weight": 151}}})
    page.wait_for_function(f"!!JSON.parse(localStorage.getItem('{KEY}')).days['{NEXT_MON}']")
    assert MON not in stored(page)["days"]
    go(page, "Progress")
    assert page.locator("#view img").count() == 1  # photos untouched
    go(page, "Settings")
    page.click("button:text-is('Undo last restore')")
    page.wait_for_function(f"!!JSON.parse(localStorage.getItem('{KEY}')).days['{MON}']")
    assert stored(page)["days"] == original["days"]


def test_export_restore_roundtrip_includes_photos(page, tmp_path, browser, base_url):
    upload_photo(page, png(tmp_path / "p.png", 32), 1)
    log_meal(page)
    go(page, "Settings")
    with page.expect_download() as dl:
        page.click("button:text-is('Export all data')")
    path = dl.value.path()
    fresh = browser.new_context().new_page()
    fresh.on("dialog", lambda d: d.accept())
    fresh.goto(base_url)
    go(fresh, "Settings")
    fresh.set_input_files(JSON_INPUT, str(path))
    fresh.wait_for_function(f"!!JSON.parse(localStorage.getItem('{KEY}')||'{{}}').days?.['{MON}']")
    go(fresh, "Progress")
    fresh.wait_for_selector("#view img")
    fresh.context.close()


# ---- configuration & privacy ----

def test_training_phases_configurable(page):
    go(page, "Settings")
    page.click("button:text-is('Add phase')")
    commit(page.locator("input[aria-label='Phase name']"), "Travel")
    commit(page.locator("input[aria-label='Phase start']"), "2030-01-01")
    commit(page.locator("input[aria-label='Phase end']"), "2030-01-10")
    page.select_option("select[aria-label='Phase equipment']", "home")
    set_date(page, MON)
    go(page, "Workout")
    assert exercise(page, "Strict pull-ups").count() == 1  # limited-equipment table
    assert "4 × 6–10" in exercise(page, "Strict pull-ups").inner_text()
    go(page, "Settings")
    page.select_option("select[aria-label='Phase volume']", "reduced")
    set_date(page, MON)
    go(page, "Workout")
    assert "2 × 6–10" in exercise(page, "Strict pull-ups").inner_text() and "3–4 RIR" in page.inner_text("#view")
    go(page, "Settings")
    page.select_option("select[aria-label='Phase volume']", "3")
    set_date(page, MON)
    go(page, "Workout")
    assert "3 × 6–10" in exercise(page, "Strict pull-ups").inner_text()
    set_date(page, NEXT_MON)  # outside the phase: full gym
    assert exercise(page, "Bench press").count() == 1
    go(page, "Today")
    set_date(page, MON)
    assert "TRAVEL" in page.inner_text("#view")


def test_no_personal_defaults_in_fresh_app(page):
    text = page.inner_text("body")
    assert "Calories\n0 / —" in text
    go(page, "Progress")
    assert "Milestone" not in page.inner_text("#view")
    go(page, "Settings")
    commit(page.locator("label", has_text="Bodyweight milestone").locator("input"), "160")
    commit(page.locator("label", has_text="Calories").locator("input"), "0")
    assert stored(page)["targets"] == {"goal": 160}
    go(page, "Progress")
    assert "Milestone: 160 lb" in page.inner_text("#view")


def test_cleared_date_falls_back_to_today(page):
    page.fill("#date", "")
    page.dispatch_event("#date", "change")
    assert page.input_value("#date") != ""
    assert "undefined" not in page.inner_text("#view")


# ---- release preparation ----

def test_setup_reminder_until_configured(page):
    text = page.inner_text("#view")
    assert "Setup needed" in text and "No training phases set" in text
    assert "Missing: daily calorie target, daily protein target, bodyweight milestone" in text
    go(page, "Workout")
    assert "No training phases set" in page.inner_text("#view")
    go(page, "Settings")
    for label, value in [("Calories", "2500"), ("Protein g", "120"), ("Bodyweight milestone", "160")]:
        commit(page.locator("label", has_text=label).locator("input"), value)
    page.click("button:text-is('Add phase')")
    go(page, "Today")
    assert "Setup needed" not in page.inner_text("#view")
    go(page, "Settings")
    page.click("button:text-is('Remove')")
    page.locator("label", has_text="Don't warn about dates outside").locator("input").check()
    go(page, "Workout")
    assert "Setup needed" not in page.inner_text("#view")


def legacy(*srcs):
    return {"days": {}, "photos": [{"date": MON, "src": s} for s in srcs], "targets": {}}


def photo_count(page, n):
    go(page, "Progress")
    page.wait_for_function(f"document.querySelectorAll('#view img').length === {n}")
    page.wait_for_timeout(300)
    assert page.locator("#view img").count() == n


def test_interrupted_photo_migration_does_not_duplicate(page):
    a, b = "data:image/png;base64,AAAA", "data:image/png;base64,BBBB"
    seed(page, legacy(a, b))
    page.wait_for_function(f"JSON.parse(localStorage.getItem('{KEY}')).photos.length === 0")
    # Simulate the tab closing after the IndexedDB copy but before localStorage was updated
    # (legacy photos still present, even in a different order): migration must not duplicate.
    seed(page, legacy(b, a))
    page.wait_for_function(f"JSON.parse(localStorage.getItem('{KEY}')).photos.length === 0")
    photo_count(page, 2)


def test_legacy_photos_kept_when_photo_storage_unavailable(page):
    page.context.add_init_script("indexedDB.open = () => { throw new Error('blocked') }")
    seed(page, legacy("data:image/png;base64,AAAA"))
    photo_count(page, 1)
    assert "Photo storage is unavailable" in page.inner_text("#view")
    assert len(stored(page)["photos"]) == 1  # not removed from localStorage


def test_undo_restore_is_reversible_and_keeps_later_changes(page, tmp_path):
    log_meal(page, MON)
    restore_file(page, tmp_path, {"days": {NEXT_MON: {"weight": 151}}})
    page.wait_for_function(f"!!JSON.parse(localStorage.getItem('{KEY}')).days['{NEXT_MON}']")
    log_meal(page, NEXT_MON, 1)  # change made after the restore
    go(page, "Settings")
    page.click("button:text-is('Undo last restore')")
    page.wait_for_function(f"!!JSON.parse(localStorage.getItem('{KEY}')).days['{MON}']")
    assert list(stored(page)["days"]) == [MON]
    page.reload()  # state survives reload
    go(page, "Settings")
    page.click("button:text-is('Redo last restore')")
    page.wait_for_function(f"!!JSON.parse(localStorage.getItem('{KEY}')).days['{NEXT_MON}']")
    s = stored(page)
    assert MON not in s["days"] and s["days"][NEXT_MON]["foods"][0]["name"] == "Chicken rice bowl"
    assert page.is_visible("button:text-is('Undo last restore')")


# ---- independent review fixes ----

DELAY_IDB = """(() => { const real = indexedDB.open.bind(indexedDB);
  indexedDB.open = (...a) => { const fake = {};
    setTimeout(() => { const r = real(...a);
      r.onupgradeneeded = () => { fake.result = r.result; fake.onupgradeneeded?.() };
      r.onsuccess = () => { fake.result = r.result; fake.onsuccess?.() };
      r.onerror = () => { fake.error = r.error; fake.onerror?.() } }, 1500);
    return fake } })()"""
BREAK_SAVE = "() => { window._setItem = Storage.prototype.setItem; Storage.prototype.setItem = () => { throw new DOMException('full', 'QuotaExceededError') } }"
FIX_SAVE = "() => { Storage.prototype.setItem = window._setItem }"


def wait_dialog(page, text, timeout=10000):
    for _ in range(timeout // 100):
        if any(text in d for d in page.dialogs):
            return
        page.wait_for_timeout(100)
    raise AssertionError(f"no dialog containing {text!r}: {page.dialogs}")


def export_json(page):
    go(page, "Settings")
    with page.expect_download() as dl:
        page.click("button:text-is('Export all data')")
    return json.loads(open(dl.value.path(), encoding="utf-8").read())


def test_export_waits_for_photos_to_load(page, tmp_path):
    upload_photo(page, png(tmp_path / "p.png", 16), 1)
    page.context.add_init_script(DELAY_IDB)
    page.reload()
    assert len(export_json(page)["photos"]) == 1  # clicked while photos were still loading


def test_export_warns_when_photos_unavailable(page):
    page.context.add_init_script("indexedDB.open = () => { throw new Error('blocked') }")
    seed(page, legacy("data:image/png;base64,AAAA"))
    data = export_json(page)
    assert any("will NOT include photos" in d and "only 1 older photo" in d for d in page.dialogs)
    assert len(data["photos"]) == 1


def test_warns_when_date_outside_all_phases(page):
    go(page, "Settings")
    page.click("button:text-is('Add phase')")
    commit(page.locator("input[aria-label='Phase start']"), "2030-01-01")
    commit(page.locator("input[aria-label='Phase end']"), "2030-01-10")
    set_date(page, NEXT_MON)
    go(page, "Today")
    assert f"{NEXT_MON} is outside all your training phases" in page.inner_text("#view")
    go(page, "Workout")
    assert "outside all your training phases" in page.inner_text("#view")
    assert exercise(page, "Bench press").count() == 1  # prescription logic unchanged
    set_date(page, MON)
    assert "outside all your training phases" not in page.inner_text("#view")
    go(page, "Settings")
    page.locator("label", has_text="Don't warn about dates outside").locator("input").check()
    set_date(page, NEXT_MON)
    go(page, "Workout")
    assert "Setup needed" not in page.inner_text("#view")


def restore_and_wait(page, tmp_path, data, day, name):
    restore_file(page, tmp_path, data, name)
    page.wait_for_function(f"!!JSON.parse(localStorage.getItem('{KEY}')).days['{day}']")


def test_failed_restore_keeps_records_and_undo_state(page, tmp_path):
    log_meal(page, MON)                                                       # state A
    restore_and_wait(page, tmp_path, {"days": {NEXT_MON: {"weight": 151}}}, NEXT_MON, "b1.json")  # state B, undo -> A
    before = stored(page)
    page.evaluate(BREAK_SAVE)
    page.dialogs.clear()
    restore_file(page, tmp_path, {"days": {"2030-02-04": {"weight": 152}}}, "b2.json")
    wait_dialog(page, "Restore failed")
    page.evaluate(FIX_SAVE)
    assert stored(page) == before
    page.reload()
    assert stored(page) == before
    go(page, "Settings")
    page.click("button:text-is('Undo last restore')")  # still returns to A, not to B
    page.wait_for_function(f"!!JSON.parse(localStorage.getItem('{KEY}')).days['{MON}']")
    assert list(stored(page)["days"]) == [MON]


def test_failed_undo_keeps_records_and_undo_state(page, tmp_path):
    log_meal(page, MON)
    restore_and_wait(page, tmp_path, {"days": {NEXT_MON: {"weight": 151}}}, NEXT_MON, "b1.json")
    before = stored(page)
    page.evaluate(BREAK_SAVE)
    go(page, "Settings")
    page.dialogs.clear()
    page.click("button:text-is('Undo last restore')")
    wait_dialog(page, "Nothing was changed")
    page.evaluate(FIX_SAVE)
    assert stored(page) == before
    page.reload()
    go(page, "Settings")
    page.wait_for_selector("button:text-is('Undo last restore')")  # label unchanged, not "Redo"


def put_pending(page, applies_to_current):
    page.evaluate("""m => store('meta', s => s.put({snapshot: JSON.stringify({days: {}, targets: {}, settings: {phases: []}, photos: []}),
        appliesTo: m ? hash(localStorage.getItem(KEY)) : 'x', state: 'undo'}, 'pending'))""", applies_to_current)


def test_interrupted_restore_is_resolved_on_next_load(page):
    log_meal(page, MON)
    # Tab closed after the pending undo copy was written but BEFORE records were saved:
    put_pending(page, False)
    page.reload()
    go(page, "Settings")
    page.wait_for_timeout(500)
    assert not page.is_visible("button:text-is('Undo last restore')")
    assert page.evaluate("store('meta', s => s.get('pending'))") is None
    # Tab closed AFTER records were saved but before the undo copy was activated:
    put_pending(page, True)
    page.reload()
    go(page, "Settings")
    page.wait_for_selector("button:text-is('Undo last restore')")
