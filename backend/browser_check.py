"""Runs inside a project's computer: drives a real browser through steps and prints one JSON report."""
import base64
import json
import os
import re
import sys

from playwright.sync_api import sync_playwright

EXPECTED = re.compile(r"status of (400|401|403|409|422)")
SIZES = {"desktop": (1280, 800), "phone": (390, 844)}


def target(page, step):
    if step.get("selector"):
        return page.locator(step["selector"]).first
    text = step.get("text") or ""
    exact = re.compile("^\\s*" + re.escape(text) + "\\s*$", re.I)
    if step["action"] in ("fill", "select"):
        for found in (page.get_by_label(text), page.get_by_placeholder(text)):
            if found.count():
                return found.first
        return page.get_by_role("textbox", name=text).first
    for found in (page.get_by_role("button", name=exact), page.get_by_role("link", name=exact), page.get_by_text(exact), page.get_by_text(text)):
        if found.count():
            return found.first
    return page.get_by_text(text).first


def perform(page, base, step):
    action = step["action"]
    if action == "goto":
        page.goto(base + (step.get("value") or "/").lstrip("/"), wait_until="load", timeout=30000)
        page.wait_for_timeout(500)
    elif action == "click":
        target(page, step).click(timeout=8000)
    elif action == "fill":
        target(page, step).fill(step.get("value") or "", timeout=8000)
    elif action == "select":
        target(page, step).select_option(step.get("value") or "", timeout=8000)
    elif action == "press":
        page.keyboard.press(step.get("value") or "Enter")
    elif action == "wait":
        page.wait_for_timeout(min(int(step.get("value") or 500), 10000))
    elif action == "reload":
        page.reload(wait_until="load")
    elif action == "expect_text":
        page.get_by_text(step.get("text") or step.get("value") or "").first.wait_for(state="visible", timeout=8000)
    elif action == "expect_gone":
        page.get_by_text(step.get("text") or step.get("value") or "").first.wait_for(state="hidden", timeout=8000)
    elif action == "expect_visible":
        found = page.locator(step["selector"]) if step.get("selector") else page.get_by_text(step.get("text") or step.get("value") or "")
        found.first.wait_for(state="visible", timeout=8000)
    else:
        raise ValueError("Unknown action " + action)


def main():
    spec = json.load(open(sys.argv[1]))
    width, height = SIZES[spec["viewport"]]
    base = f"http://127.0.0.1:{spec['port']}/"
    problems, passed, failed, shot = [], [], "", ""
    with sync_playwright() as p:
        options = {"args": ["--no-sandbox"]}
        if os.environ.get("REV9_CHROMIUM"):
            options["executable_path"] = os.environ["REV9_CHROMIUM"]
        browser = p.chromium.launch(**options)
        page = browser.new_page(viewport={"width": width, "height": height}, is_mobile=spec["viewport"] == "phone", has_touch=spec["viewport"] == "phone")
        page.on("pageerror", lambda e: problems.append("Page error: " + str(e)[:300]))
        page.on("console", lambda m: problems.append("Console error: " + m.text[:300]) if m.type == "error" and not EXPECTED.search(m.text) and "favicon" not in (m.location or {}).get("url", "") else None)
        page.on("response", lambda r: problems.append(f"HTTP {r.status} from {r.url[:200]}") if r.status >= 500 else None)
        page.on("dialog", lambda d: d.accept())
        steps = spec["steps"]
        if not steps or steps[0]["action"] != "goto":
            steps = [{"action": "goto", "value": "/"}, *steps]
        for index, step in enumerate(steps, 1):
            label = " ".join(str(v) for v in step.values() if v)[:120]
            try:
                perform(page, base, step)
                passed.append(label)
            except Exception as error:
                failed = f"Step {index} ({label}) failed: {str(error).splitlines()[0][:300]}"
                break
        page.wait_for_timeout(400)
        overflow = page.evaluate("document.documentElement.scrollWidth - window.innerWidth")
        if overflow > 4:
            problems.append(f"Layout: the page is {overflow}px wider than the {spec['viewport']} screen.")
        text = page.evaluate("document.body ? document.body.innerText.slice(0, 1500) : ''")
        if not text.strip() and not page.locator("canvas,svg,img,video").count():
            problems.append("The page is blank.")
        shot = base64.b64encode(page.screenshot(type="jpeg", quality=60)).decode()
        browser.close()
    print(json.dumps({"ok": not failed and not problems, "failed": failed, "problems": problems[:12], "passed": passed, "text": text, "shot": shot}))


main()
