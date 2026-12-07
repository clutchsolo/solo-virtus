"""Baseline behavior of the app. These must pass on the original prototype AND after every change.

Dates use 2030 so they fall outside any personal training-phase configuration (plain full-gym program).
2030-01-07 is a Monday.
"""
import json

from conftest import commit, exercise, go, set_date, stored

MON, NEXT_MON, WED = "2030-01-07", "2030-01-14", "2030-01-09"


def test_loads_with_all_tabs(page):
    tabs = page.locator("#nav button").all_inner_texts()
    assert tabs == ["Today", "Workout", "Nutrition", "Recovery", "Running", "Progress", "Settings"]
    assert page.errors == []


def test_monday_gym_workout_and_set_logging(page):
    set_date(page, MON)
    go(page, "Workout")
    assert "Upper A · Strength" in page.inner_text("#view")
    bench = exercise(page, "Bench press")
    assert "3 × 4–6" in bench.inner_text()
    bench.locator("input[aria-label=Weight]").first.fill("135")
    bench.locator("input[aria-label='Reps or duration']").first.fill("5")
    bench.locator("input[type=checkbox]").first.check()
    assert page.is_visible("#timer")
    page.reload()
    set_date(page, MON)
    go(page, "Workout")
    bench = exercise(page, "Bench press")
    assert bench.locator("input[aria-label=Weight]").first.input_value() == "135"
    assert bench.locator("input[type=checkbox]").first.is_checked()


def test_previous_performance_shown_next_week(page):
    set_date(page, MON)
    go(page, "Workout")
    bench = exercise(page, "Bench press")
    bench.locator("input[aria-label=Weight]").first.fill("135")
    bench.locator("input[aria-label='Reps or duration']").first.fill("5")
    bench.locator("input[type=checkbox]").first.check()
    set_date(page, NEXT_MON)
    assert "Last logged: 135 × 5" in exercise(page, "Bench press").inner_text()


def test_wednesday_is_run(page):
    set_date(page, WED)
    assert "Easy aerobic run" in page.inner_text("#view")


def test_nutrition_quick_meal_custom_food_and_remove(page):
    set_date(page, MON)
    go(page, "Nutrition")
    page.click("button:text-is('Log meal') >> nth=0")
    page.fill("#food", "Banana")
    page.fill("#cal", "105")
    page.fill("#pro", "1")
    page.click("button:text-is('Add')")
    foods = stored(page)["days"][MON]["foods"]
    assert [f["name"] for f in foods] == ["Eggs, toast & oat shake", "Banana"]
    assert "1165" in page.inner_text("#view")
    page.click("button:text-is('Remove') >> nth=1")
    assert len(stored(page)["days"][MON]["foods"]) == 1


def test_recovery_flags_reduce_and_pain_rests(page):
    set_date(page, MON)
    go(page, "Recovery")
    labels = page.locator("label")
    commit(labels.filter(has_text="Sleep hours").locator("input"), "5")
    commit(labels.filter(has_text="Energy /10").locator("input"), "3")
    assert "Reduce workload" in page.inner_text("#view")
    go(page, "Workout")
    assert "2 × 4–6" in exercise(page, "Bench press").inner_text()
    go(page, "Recovery")
    page.locator("label", has_text="Pain, illness").locator("input").check()
    assert "Rest / assess symptoms" in page.inner_text("#view")
    go(page, "Workout")
    assert page.locator("section:has(b)").count() == 0


def test_running_log_and_remove(page):
    set_date(page, MON)
    go(page, "Running")
    page.fill("#miles", "3.1")
    page.fill("#mins", "28")
    page.click("button:text-is('Save activity')")
    assert "3.1 mi · 28 min" in page.inner_text("#view")
    page.click("button:text-is('Remove')")
    assert stored(page)["days"][MON]["runs"] == []


def test_bodyweight_and_history(page):
    set_date(page, MON)
    go(page, "Progress")
    commit(page.locator("input[placeholder=lbs]"), "150.5")
    assert stored(page)["days"][MON]["weight"] == 150.5
    assert f"{MON} · 150.5 lb" in page.inner_text("#view")


def test_timer_start_and_stop(page):
    set_date(page, MON)
    go(page, "Workout")
    exercise(page, "Bench press").locator("button", has_text="Rest").click()
    assert page.inner_text("#clock").startswith("Rest 2:") or page.inner_text("#clock").startswith("Rest 3:")
    page.click("button:text-is('Stop timer')")
    assert not page.is_visible("#timer")


def test_export_contains_records(page):
    set_date(page, MON)
    go(page, "Nutrition")
    page.click("button:text-is('Log meal') >> nth=1")
    go(page, "Settings")
    with page.expect_download() as dl:
        page.click("button:text-is('Export all data')")
    data = json.loads(open(dl.value.path(), encoding="utf-8").read())
    assert data["days"][MON]["foods"][0]["name"] == "Chicken rice bowl"
    assert isinstance(data["photos"], list) and "targets" in data


def test_restore_valid_backup(page, tmp_path):
    backup = {"days": {MON: {"sets": {}, "foods": [{"name": "Oats", "cal": 300, "protein": 10}],
                             "recovery": {}, "runs": []}},
              "photos": [], "targets": {"cal": 2500, "protein": 120}}
    f = tmp_path / "b.json"
    f.write_text(json.dumps(backup))
    go(page, "Settings")
    page.set_input_files("input[accept='application/json']", str(f))
    page.wait_for_function(f"(JSON.parse(localStorage.getItem('soloVirtus1')||'{{}}').days||{{}})['{MON}']")
    s = stored(page)
    assert s["days"][MON]["foods"][0]["name"] == "Oats"
    assert s["targets"]["cal"] == 2500


def test_coach_checkin_copies_json(page):
    page.context.grant_permissions(["clipboard-read", "clipboard-write"])
    go(page, "Settings")
    page.click("button:text-is('Copy coaching check-in')")
    text = page.evaluate("navigator.clipboard.readText()")
    assert '"plan"' in text and '"recent"' in text
