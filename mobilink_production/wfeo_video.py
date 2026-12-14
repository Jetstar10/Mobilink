"""MOBILINK — WFEO Hackathon submission video (≈5 min, 1920×1080, burned-in English subtitles).

Records real interactions with the running apps (backend :8000, passenger :5173, admin :5174),
adds neural narration (edge-tts) and title cards, and renders to output_wfeo/.
Only writes inside output_wfeo/

    python wfeo_video.py            # full run
    python wfeo_video.py --skip-record   # reuse recorded clips, re-render only
"""
import asyncio
import hashlib
import json
import re
import shutil
import subprocess
import sys
import time
import urllib.request
import wave
from pathlib import Path

import edge_tts
import imageio_ffmpeg
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent
OUT = ROOT / "output_wfeo"
CLIPS = OUT / "clips"
VOICE = OUT / "voice"
CARDS = OUT / "cards"
FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()
PASSENGER = "http://localhost:5173"
ADMIN = "http://localhost:5174"
API = "http://127.0.0.1:8000"
VOICE_NAME = "en-US-AriaNeural"
VOICE_RATE = "+7%"
W, H, FPS = 1920, 1080, 25
VIEW = {"width": 1600, "height": 900}
LEAD_IN = 0.35   # silence before narration in each scene
TAIL = 0.55      # silence after narration
MAX_TOTAL = 299.0
TAMPINES = {"latitude": 1.35252, "longitude": 103.94468}

SCENES = [
    {"id": "opening", "kind": "card", "card": {"eyebrow": "WFEO HACKATHON 2027 · INCLUSIVE MOBILITY", "title": "A trip across town shouldn't need guesswork.", "sub": "How far will I walk? Where do I change? Is there space for my wheelchair?", "art": "elderly-couple.svg", "theme": "dark"},
     "text": "For an older adult, or someone using a wheelchair or a walking frame, a trip across Singapore raises questions most route apps never answer. How far will I really walk? Where do I change trains, and which way do I go? Is the next bus crowded, and is the wheelchair space free? And can I trust what the app tells me?"},
    {"id": "answer", "kind": "card", "card": {"eyebrow": "OUR SOLUTION", "title": "MOBILINK", "sub": "Plans around each person's limits · Explains every step plainly · Honest about what is real, estimated or unknown", "art": "transport-neighbourhood.svg", "theme": "mint"},
     "text": "The WFEO Hackathon challenges engineers to make mobility inclusive. Our answer is MOBILINK: a public-transport companion that plans around each person's limits, explains every step in plain language, and is honest about what is real, what is estimated, and what is unknown.",
     "say": "The W F E O Hackathon challenges engineers to make mobility inclusive. Our answer is Mobilink: a public-transport companion that plans around each person's limits, explains every step in plain language, and is honest about what is real, what is estimated, and what is unknown."},
    {"id": "home", "kind": "app", "action": "home", "label": "Passenger app · designed for older users",
     "text": "The passenger app is designed for older users: large text, big touch targets, strong contrast and five simple tabs. Every piece of information carries a label showing whether it is live, static, estimated, reported or simulated."},
    {"id": "needs", "kind": "app", "action": "needs", "label": "My needs · two separate walking limits",
     "text": "Travellers first tell MOBILINK what they can manage. Instead of one vague walking limit, there are two: the longest walk without a break, and the total walking for the whole trip. They can also choose how many train changes feel comfortable, and needs such as step-free routes or places to rest.",
     "say": "Travellers first tell Mobilink what they can manage. Instead of one vague walking limit, there are two: the longest walk without a break, and the total walking for the whole trip. They can also choose how many train changes feel comfortable, and needs such as step-free routes or places to rest."},
    {"id": "plan", "kind": "app", "action": "plan", "label": "Real MRT network + OpenStreetMap footpaths",
     "text": "Now a real trip, from Tampines Mall to MacPherson Community Club. MOBILINK searches the actual MRT network with a shortest-path algorithm, and routes each walk along OpenStreetMap footpaths. The recommendation: a 349 metre walk, the Downtown Line from Tampines towards Bukit Panjang, then a 591 metre walk from Mattar. The card explains why it fits: every walk, and the total, is within the traveller's limits.",
     "say": "Now a real trip, from Tampines Mall to MacPherson Community Club. Mobilink searches the actual M R T network with a shortest-path algorithm, and routes each walk along OpenStreetMap footpaths. The recommendation: a 349 metre walk, the Downtown Line from Tampines towards Bukit Panjang, then a 591 metre walk from Mattar. The card explains why it fits: every walk, and the total, is within the traveller's limits."},
    {"id": "interchange", "kind": "app", "action": "interchange", "label": "Clear train changes · official line colours and codes",
     "text": "Train legs show the line in its official colour, the station codes, the direction to board, and every stop on the way. When a change is needed, MOBILINK says it plainly: change trains at Bugis, from DT14 on the Downtown Line to EW12 on the East-West Line, towards Pasir Ris. Interchange walking time and lift access are not in our data, so they are marked unknown, never guessed.",
     "say": "Train legs show the line in its official colour, the station codes, the direction to board, and every stop on the way. When a change is needed, Mobilink says it plainly: change trains at Bugis, from D T 14 on the Downtown Line to E W 12 on the East-West Line, towards Pasir Ris. Interchange walking time and lift access are not in our data, so they are marked unknown, never guessed."},
    {"id": "navigator", "kind": "app", "action": "navigator", "label": "Step-by-step walking guidance",
     "text": "Long lists of directions are overwhelming, so each walk becomes a step-by-step guide: one instruction at a time, a large arrow, the distance to the next turn, and big Previous and Next buttons. Without reliable GPS, MOBILINK never assumes a step is done; the traveller moves on when ready.",
     "say": "Long lists of directions are overwhelming, so each walk becomes a step-by-step guide: one instruction at a time, a large arrow, the distance to the next turn, and big Previous and Next buttons. Without reliable G P S, Mobilink never assumes a step is done; the traveller moves on when ready."},
    {"id": "map3d", "kind": "app", "action": "map3d", "label": "3D map · real OpenStreetMap buildings",
     "text": "For people who find flat maps hard to read, the same walk can be seen in 3D, using real building footprints and heights from OpenStreetMap. Buildings without height data are marked as estimated, so landmarks match what the traveller will see.",
     "say": "For people who find flat maps hard to read, the same walk can be seen in three D, using real building footprints and heights from OpenStreetMap. Buildings without height data are marked as estimated, so landmarks match what the traveller will see."},
    {"id": "guide3d", "kind": "app", "action": "guide3d", "label": "3D walking guide · nothing invented",
     "text": "The 3D walking guide turns the real route into a friendly scene, with numbered waypoints, large arrows and a walk-through playback. We never draw ramps, benches or crossings we cannot verify. The trees are illustrative; the route is real.",
     "say": "The three D walking guide turns the real route into a friendly scene, with numbered waypoints, large arrows and a walk-through playback. We never draw ramps, benches or crossings we cannot verify. The trees are illustrative; the route is real."},
    {"id": "location", "kind": "app", "action": "location", "label": "Location you can trust",
     "text": "Location sharing is built for trust. MOBILINK shows how accurate each fix is, in metres, with a circle and a time stamp. When accuracy is poor, it asks before using it as the start. And stop sharing really stops: the marker, the circle and everything derived from the position disappear at once.",
     "say": "Location sharing is built for trust. Mobilink shows how accurate each fix is, in metres, with a circle and a time stamp. When accuracy is poor, it asks before using it as the start. And stop sharing really stops: the marker, the circle and everything derived from the position disappear at once."},
    {"id": "buses", "kind": "app", "action": "buses", "label": "Bus accessibility · simulated demo data",
     "text": "In this demonstration, simulated buses run along real roads. Tap a bus to see its stops in order, arrival estimates and crowding, then look inside: a 3D cutaway shows priority seats, wheelchair bays, doors and the ramp, always labelled as simulated, never as live occupancy.",
     "say": "In this demonstration, simulated buses run along real roads. Tap a bus to see its stops in order, arrival estimates and crowding, then look inside: a three D cutaway shows priority seats, wheelchair bays, doors and the ramp, always labelled as simulated, never as live occupancy."},
    {"id": "admin_fleet", "kind": "app", "action": "admin_fleet", "label": "Operator dashboard",
     "text": "Operators use the admin dashboard. Here, an operator marks this bus as crowded, and reports a ramp fault."},
    {"id": "passenger_update", "kind": "app", "action": "passenger_update", "label": "Passenger app · updates in about a second",
     "text": "Within about a second, the passenger sees it, and can decide to wait for the next bus. Even a wheelchair bay being taken shows up live."},
    {"id": "report", "kind": "app", "action": "report", "label": "Community access reports",
     "text": "Travellers can report problems such as a broken lift or a blocked footpath. Reports are saved, and clearly marked as unverified."},
    {"id": "moderation", "kind": "app", "action": "moderation", "label": "Review with an audit trail",
     "text": "Staff review each report, and every decision is recorded in an audit trail. Only verified reports change trip advice, so a single wrong report cannot mislead everyone."},
    {"id": "overview", "kind": "app", "action": "overview", "label": "Data-driven dashboard",
     "text": "The dashboard's indicators come straight from the data, with their sources and freshness shown. MOBILINK is ready to connect OneMap journey planning and LTA DataMall live bus arrivals as soon as credentials are provided.",
     "say": "The dashboard's indicators come straight from the data, with their sources and freshness shown. Mobilink is ready to connect OneMap journey planning and L T A DataMall live bus arrivals as soon as credentials are provided."},
    {"id": "closing", "kind": "card", "card": {"eyebrow": "SDG 11.2 · ACCESSIBLE TRANSPORT FOR ALL", "title": "Inclusive journeys start with clear, honest information.", "sub": "Next: co-design with older adults and wheelchair users · verified accessibility data · live OneMap and LTA feeds", "art": "wheelchair-traveller.svg", "theme": "dark", "brand": True},
     "text": "MOBILINK supports Sustainable Development Goal 11.2: accessible transport for all, with special attention to older persons and people with disabilities. Our next step is testing with older adults and wheelchair users, and connecting verified accessibility data. MOBILINK: inclusive journeys start with clear, honest information.",
     "say": "Mobilink supports Sustainable Development Goal eleven point two: accessible transport for all, with special attention to older persons and people with disabilities. Our next step is testing with older adults and wheelchair users, and connecting verified accessibility data. Mobilink: inclusive journeys start with clear, honest information."},
]


# ----------------------------------------------------------------------------- utils
def ffmpeg(*args, cwd=None):
    subprocess.run([FFMPEG, "-hide_banner", "-loglevel", "error", "-y", *map(str, args)], check=True, cwd=cwd)


def wav_seconds(path):
    with wave.open(str(path)) as handle:
        return handle.getnframes() / handle.getframerate()


def api(path, body=None, method=None):
    data = json.dumps(body).encode() if body is not None else None
    request = urllib.request.Request(API + path, data=data, method=method or ("POST" if data is not None or method == "POST" else "GET"),
                                     headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=120) as response:
        return json.load(response)


# ----------------------------------------------------------------------------- voice
async def synth(scene):
    say = scene.get("say", scene["text"])
    key = hashlib.sha256(f"{VOICE_NAME}|{VOICE_RATE}|{say}".encode()).hexdigest()[:12]
    mp3 = VOICE / f"{scene['id']}-{key}.mp3"
    meta = VOICE / f"{scene['id']}-{key}.json"
    if not mp3.exists() or not meta.exists():
        communicate = edge_tts.Communicate(say, VOICE_NAME, rate=VOICE_RATE, boundary="WordBoundary")
        audio, words = bytearray(), []
        async for message in communicate.stream():
            if message["type"] == "audio":
                audio.extend(message["data"])
            elif message["type"] == "WordBoundary":
                words.append({"offset": message["offset"] / 1e7, "duration": message["duration"] / 1e7, "text": message["text"]})
        mp3.write_bytes(bytes(audio))
        meta.write_text(json.dumps(words))
    wav = VOICE / f"{scene['id']}.wav"
    ffmpeg("-i", mp3, "-ar", "48000", "-ac", "2", wav)
    scene["voice"] = wav
    scene["words"] = json.loads(meta.read_text())
    scene["voiceSeconds"] = wav_seconds(wav)
    scene["duration"] = round(LEAD_IN + scene["voiceSeconds"] + TAIL, 2)


def caption_chunks(text):
    """Split narration into readable subtitle lines (≤ 42 chars, break at punctuation)."""
    words = text.split()
    chunks, current = [], []
    for word in words:
        trial = " ".join(current + [word])
        if current and len(trial) > 42:
            chunks.append(current)
            current = [word]
        else:
            current.append(word)
        if re.search(r"[.!?:;]$", word) and len(" ".join(current)) > 18:
            chunks.append(current)
            current = []
    if current:
        chunks.append(current)
    return [" ".join(chunk) for chunk in chunks]


def scene_captions(scene, start):
    """Time each subtitle line with the neural voice's word boundaries (proportional word mapping)."""
    chunks = caption_chunks(scene["text"])
    total_words = sum(len(chunk.split()) for chunk in chunks)
    words = scene["words"]
    spoken = len(words)
    items, index = [], 0
    for chunk in chunks:
        count = len(chunk.split())
        first = words[min(spoken - 1, round(index * spoken / total_words))]
        last = words[min(spoken - 1, max(0, round((index + count) * spoken / total_words) - 1))]
        begin = start + LEAD_IN + first["offset"]
        end = start + LEAD_IN + last["offset"] + last["duration"] + 0.15
        items.append({"start": begin, "end": max(end, begin + 0.9), "text": chunk})
        index += count
    for current, following in zip(items, items[1:]):
        current["end"] = min(current["end"], following["start"] - 0.02)
    return items


def srt_time(seconds):
    ms = int(round(seconds * 1000))
    return f"{ms // 3600000:02}:{ms // 60000 % 60:02}:{ms // 1000 % 60:02},{ms % 1000:03}"


# ----------------------------------------------------------------------------- title cards
CARD_HTML = """<!doctype html><html><head><meta charset="utf-8"><style>
*{box-sizing:border-box}body{margin:0;width:1920px;height:1080px;font-family:'Segoe UI',Inter,sans-serif;overflow:hidden}
.card{position:relative;width:100%;height:100%;display:grid;grid-template-columns:1.05fr .95fr;align-items:center;padding:0 130px;gap:60px}
.dark{background:radial-gradient(circle at 75% 40%,#1f6b4f 0,#164e3b 38%,#0f3326 100%);color:#fffdf7}
.mint{background:linear-gradient(135deg,#e2f1e7,#f8f7f2 65%,#f5ecd6);color:#183129}
.eyebrow{font-size:28px;font-weight:800;letter-spacing:.14em;color:#f5dda7}.mint .eyebrow{color:#2f7a57}
h1{font-size:92px;line-height:1.04;margin:26px 0 34px;font-weight:850;letter-spacing:-.02em}
p{font-size:38px;line-height:1.42;margin:0;opacity:.92;max-width:900px}
img{width:100%;max-height:760px;object-fit:contain;filter:drop-shadow(0 30px 40px rgba(0,0,0,.25))}
.brand{position:absolute;left:130px;top:70px;display:flex;align-items:center;gap:18px;font-size:34px;font-weight:850;letter-spacing:.06em}
.brand span{width:62px;height:62px;border-radius:18px;background:#e2f1e7;color:#164e3b;display:grid;place-items:center;font-size:36px}
.mint .brand span{background:#164e3b;color:#fff}
</style></head><body><div class="card {theme}"><div class="brand"><span>M</span>MOBILINK</div>
<div><div class="eyebrow">{eyebrow}</div><h1>{title}</h1><p>{sub}</p></div><img src="{art}"></div></body></html>"""


def render_cards(browser):
    CARDS.mkdir(parents=True, exist_ok=True)
    page = browser.new_page(viewport={"width": W, "height": H})
    for scene in SCENES:
        if scene["kind"] != "card":
            continue
        card = scene["card"]
        html = CARD_HTML
        for key in ("theme", "eyebrow", "title", "sub"):
            html = html.replace("{" + key + "}", card[key])
        html = html.replace("{art}", (ROOT / "illustrations" / card["art"]).as_uri())
        path = CARDS / f"{scene['id']}.html"
        path.write_text(html, encoding="utf-8")
        page.goto(path.as_uri())
        page.wait_for_timeout(400)
        page.screenshot(path=str(CARDS / f"{scene['id']}.png"))
    page.close()


# ----------------------------------------------------------------------------- recording helpers
CURSOR_JS = """
(() => {
  const install = () => {
    if (document.getElementById('demo-cursor')) return;
    const c = document.createElement('div'); c.id = 'demo-cursor';
    c.style.cssText = 'position:fixed;left:0;top:0;width:26px;height:26px;margin:-4px 0 0 -4px;z-index:2147483647;pointer-events:none;transition:transform .05s linear';
    c.innerHTML = '<svg width="26" height="26" viewBox="0 0 24 24"><path d="M3 2l7 19 2.6-7.4L20 11z" fill="#183129" stroke="#fff" stroke-width="1.6"/></svg>';
    document.body.appendChild(c);
    addEventListener('mousemove', e => { c.style.transform = `translate(${e.clientX}px,${e.clientY}px)` }, true);
    addEventListener('mousedown', e => {
      const r = document.createElement('div');
      r.style.cssText = `position:fixed;left:${e.clientX-22}px;top:${e.clientY-22}px;width:44px;height:44px;border-radius:50%;border:4px solid #e0a43a;z-index:2147483646;pointer-events:none;animation:demoRipple .6s ease-out forwards`;
      document.body.appendChild(r); setTimeout(() => r.remove(), 650);
    }, true);
    const s = document.createElement('style'); s.textContent = '@keyframes demoRipple{from{transform:scale(.4);opacity:1}to{transform:scale(1.6);opacity:0}}'; document.head.appendChild(s);
  };
  if (document.body) install(); else addEventListener('DOMContentLoaded', install);
})();
"""

LABEL_JS = """label => {
  let el = document.getElementById('demo-label');
  if (!el) { el = document.createElement('div'); el.id = 'demo-label'; document.body.appendChild(el); }
  el.style.cssText = 'position:fixed;right:28px;top:96px;z-index:2147483640;background:rgba(22,78,59,.94);color:#fffdf7;font:700 22px "Segoe UI",sans-serif;padding:12px 20px;border-radius:14px;box-shadow:0 10px 26px rgba(0,0,0,.25);border-left:6px solid #f5dda7';
  el.textContent = label;
}"""


class Scene:
    def __init__(self, page, budget):
        self.page = page
        self.budget = budget
        self.t0 = time.monotonic()

    def left(self):
        return self.budget - (time.monotonic() - self.t0)

    def wait(self, seconds):
        seconds = min(seconds, max(0, self.left() - 0.2))
        if seconds > 0:
            self.page.wait_for_timeout(int(seconds * 1000))

    def move(self, locator, click=True):
        locator.scroll_into_view_if_needed()
        box = locator.bounding_box()
        if not box:
            if click:
                locator.click()
            return
        x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
        self.page.mouse.move(x, y, steps=18)
        self.page.wait_for_timeout(180)
        if click:
            self.page.mouse.down()
            self.page.mouse.up()

    def scroll_to(self, locator, block="center"):
        locator.evaluate(f"el => el.scrollIntoView({{behavior: 'smooth', block: '{block}'}})")
        self.page.wait_for_timeout(900)

    def scroll_by(self, pixels):
        self.page.evaluate(f"window.scrollBy({{top: {pixels}, behavior: 'smooth'}})")
        self.page.wait_for_timeout(900)

    def finish(self):
        remaining = self.left()
        if remaining > 0:
            self.page.wait_for_timeout(int(remaining * 1000) + 300)


def nav(page, label):
    page.get_by_role("navigation", name="Main navigation").get_by_role("button", name=label).click()


def set_needs(page, longest="700", total="1200"):
    nav(page, "My needs")
    sliders = page.locator(".profile-card input[type=range]")
    sliders.nth(0).fill(longest)
    sliders.nth(1).fill(total)


def plan_trip(page, origin, destination):
    nav(page, "Plan trip")
    page.get_by_label("Starting point").fill(origin)
    page.get_by_label("Destination").fill(destination)
    page.get_by_role("button", name="Compare route options").click()
    page.get_by_role("heading", name="Trip options for you").wait_for(timeout=90000)
    page.locator(".route-card").first.wait_for()


# ----------------------------------------------------------------------------- scene actions
def act_home(s, page):
    s.wait(2.5)
    s.scroll_by(520); s.wait(3)
    s.scroll_by(600); s.wait(3)
    s.move(page.get_by_role("navigation", name="Main navigation").get_by_role("button", name="Plan trip"), click=False)
    s.wait(1.5)
    s.page.evaluate("window.scrollTo({top: 0, behavior: 'smooth'})")


def act_needs(s, page):
    nav(page, "My needs")
    page.wait_for_timeout(600)
    sliders = page.locator(".profile-card input[type=range]")
    s.scroll_to(sliders.nth(0))
    for value in ("550", "600", "650", "700"):
        sliders.nth(0).fill(value); page.wait_for_timeout(350)
    s.wait(2.5)
    for value in ("1050", "1100", "1150", "1200"):
        sliders.nth(1).fill(value); page.wait_for_timeout(350)
    s.wait(3)
    s.move(page.get_by_role("button", name="Fewer train changes", exact=True))
    s.wait(1.2)
    s.move(page.get_by_role("button", name="More train changes", exact=True))
    s.wait(2)
    s.scroll_by(420)


def act_plan(s, page):
    nav(page, "Plan trip")
    page.get_by_label("Starting point").fill("")
    page.get_by_label("Starting point").press_sequentially("Tampines Mall", delay=55)
    page.get_by_label("Destination").fill("")
    page.get_by_label("Destination").press_sequentially("MacPherson Community Club", delay=45)
    s.move(page.get_by_role("button", name="Compare route options"))
    page.get_by_role("heading", name="Trip options for you").wait_for(timeout=90000)
    card = page.locator(".route-card").first
    s.scroll_to(card, "start"); s.wait(4)
    s.scroll_to(card.locator(".route-why")); s.wait(5)
    s.scroll_to(card.locator(".mrt-leg-card").first); s.wait(4)
    s.scroll_to(card.locator(".route-leaflet-map"))


def act_interchange(s, page):
    card = page.locator(".route-card").first
    mrt = card.locator(".mrt-leg-card").first
    s.scroll_to(mrt)
    s.wait(1.5)
    s.move(mrt.locator(".mrt-stops-toggle"))
    s.wait(4)
    s.scroll_to(card.locator(".interchange-card").first); s.wait(7)
    s.scroll_to(card.locator(".mrt-leg-card").nth(1)); s.wait(3)
    s.scroll_to(card.locator(".interchange-card").first)


def act_navigator(s, page):
    nav_card = page.locator(".walk-navigator").first
    s.scroll_to(nav_card); s.wait(2)
    for _ in range(3):
        s.move(nav_card.locator(".walk-next")); s.wait(2.2)
    s.move(nav_card.locator(".walk-prev")); s.wait(2)
    s.move(nav_card.get_by_role("button", name="View all directions")); s.wait(1)
    s.scroll_to(nav_card.locator(".walk-all-steps"))


def act_map3d(s, page):
    panel = page.locator(".walk-leg-panel").first
    s.scroll_to(panel.locator(".walk-view-switch"))
    s.move(panel.get_by_role("button", name="3D map", exact=True))
    panel.locator(".map3d-canvas canvas").wait_for(timeout=30000)
    page.wait_for_timeout(1500)
    s.scroll_to(panel.locator(".map3d"), "start")
    s.wait(3)
    s.move(panel.get_by_role("button", name="↻ Rotate right")); s.wait(2.5)
    s.move(panel.get_by_role("button", name="↻ Rotate right")); s.wait(2.5)
    play = panel.get_by_role("button", name=re.compile("Play route"))
    if play.count():
        s.move(play)


def act_guide3d(s, page):
    panel = page.locator(".walk-leg-panel").first
    s.scroll_to(panel.locator(".walk-view-switch"))
    s.move(panel.get_by_role("button", name="3D walking guide", exact=True))
    panel.locator(".walk-scene-canvas canvas").wait_for(timeout=30000)
    page.wait_for_timeout(1500)
    s.scroll_to(panel.locator(".walk-scene"), "start")
    s.wait(3)
    s.move(panel.get_by_role("button", name="Next step ›")); s.wait(2.5)
    s.move(panel.get_by_role("button", name="Next step ›")); s.wait(2.5)
    s.move(panel.get_by_role("button", name=re.compile("Play walk-through")))


def act_location(s, page, context):
    control = page.locator(".location-control")
    s.wait(1.5)
    s.move(control.get_by_role("button", name="Use my location"))
    s.wait(5.5)
    s.move(control.get_by_role("button", name="Stop sharing"))
    s.wait(2.5)
    context.set_geolocation({**TAMPINES, "accuracy": 260})
    s.move(control.get_by_role("button", name="Use my location"))
    s.wait(5.5)
    s.move(control.get_by_role("button", name="Stop sharing"))


def act_buses(s, page):
    s.wait(3)
    row = page.locator(".place-row").filter(has_text="Demo bus D1").first
    s.move(row)
    detail = page.locator(".bus-detail")
    detail.wait_for()
    s.scroll_to(detail, "start"); s.wait(4)
    s.move(detail.get_by_role("button", name="View inside this bus"))
    detail.locator(".bus-cutaway canvas").wait_for(timeout=30000)
    s.scroll_to(detail.locator(".bus-inside"), "start"); s.wait(4)
    canvas = detail.locator(".bus-cutaway canvas")
    box = canvas.bounding_box()
    if box:
        page.mouse.move(box["x"] + box["width"] * 0.45, box["y"] + box["height"] * 0.5, steps=10)
        page.mouse.down(); page.mouse.move(box["x"] + box["width"] * 0.6, box["y"] + box["height"] * 0.45, steps=30); page.mouse.up()


def act_admin_fleet(s, page, bus_id):
    row = page.get_by_test_id(f"fleet-{bus_id}")
    s.scroll_to(row)
    row.get_by_role("combobox").select_option("BUS_CROWDED")
    s.move(row.get_by_role("button", name="Apply")); s.wait(2.2)
    row.get_by_role("combobox").select_option("RAMP_FAULT")
    s.move(row.get_by_role("button", name="Apply"))


def act_passenger_update(s, page, bus_id):
    detail = page.locator(".bus-detail")
    s.scroll_to(detail.locator(".bus-facts"))
    s.wait(3.5)
    api("/api/simulation/scenario", {"type": "BAY_OCCUPIED", "busId": bus_id})
    s.wait(3)


def act_report(s, page):
    form = page.locator(".report-form")
    s.scroll_to(form)
    form.locator("select[name=category]").select_option("Broken lift")
    page.get_by_label("Where is it?").press_sequentially("Tampines MRT, exit B lift", delay=40)
    page.get_by_label("What should people know?").press_sequentially("The lift to the platform is out of service.", delay=28)
    s.move(page.get_by_role("button", name="Submit report for review"))
    page.wait_for_timeout(1200)
    s.scroll_to(page.locator(".report-list article").first)


def act_moderation(s, page):
    page.get_by_label("Search reports").press_sequentially("Tampines MRT, exit B", delay=40)
    row = page.locator("tbody tr[data-testid^=report-row-]").first
    row.wait_for()
    row.get_by_role("textbox").press_sequentially("Confirmed by station staff", delay=30)
    s.move(row.get_by_role("button", name="Start review")); s.wait(1.6)
    s.move(row.get_by_role("button", name="Verify")); s.wait(1.4)
    s.move(row.get_by_role("button", name=re.compile("Audit trail")))


def act_overview(s, page):
    s.wait(4)
    s.scroll_by(430); s.wait(5)
    s.scroll_by(500)


# ----------------------------------------------------------------------------- recording
def record(browser, scene, bus_id):
    """Each scene records in its own context; set-up happens before t0 and is trimmed away."""
    action = scene["action"]
    admin = action in ("admin_fleet", "moderation", "overview")
    options = {"viewport": VIEW, "record_video_dir": str(CLIPS / "raw" / scene["id"]), "record_video_size": VIEW}
    if action == "location":
        options.update(geolocation={**TAMPINES, "accuracy": 18}, permissions=["geolocation"])
    context = browser.new_context(**options)
    context.add_init_script(CURSOR_JS)
    context.route("**/photon.komoot.io/**", lambda route: route.fulfill(json={"type": "FeatureCollection", "features": []}))
    page = context.new_page()
    started = time.monotonic()
    page.goto(ADMIN if admin else PASSENGER)
    page.wait_for_load_state("networkidle")
    page.wait_for_timeout(800)

    # ---- set-up (not shown)
    if action in ("plan", "interchange", "navigator", "map3d", "guide3d"):
        set_needs(page)
    if action in ("interchange",):
        plan_trip(page, "Rochor MRT", "Kallang MRT")
        bugis = page.locator(".route-card").first
        if bugis.locator(".interchange-card").count() == 0:
            bugis.locator(".route-expand").evaluate("el => el.click()")
            bugis.locator(".interchange-card").first.wait_for()
        page.locator(".route-card").first.locator(".route-expand").evaluate("el => el.getAttribute('aria-expanded') === 'true' && el !== document.activeElement")
        bugis.scroll_into_view_if_needed()
    if action in ("navigator", "map3d", "guide3d"):
        plan_trip(page, "Tampines Mall", "MacPherson Community Club")
    if action == "home":
        nav(page, "Home")
    if action == "needs":
        nav(page, "Home")
    if action in ("location", "buses"):
        nav(page, "Map")
        page.locator(".leaflet-marker-icon").first.wait_for(timeout=20000)
        page.wait_for_timeout(1500)
    if action == "passenger_update":
        nav(page, "Map")
        page.locator(".place-row").filter(has_text="Demo bus D1").first.wait_for()
        rows = page.locator(".place-row").filter(has_text="Demo bus D1")
        for index in range(rows.count()):
            rows.nth(index).click()
            if bus_id in page.get_by_test_id("bus-detail-id").inner_text():
                break
    if action == "report":
        nav(page, "Report issue")
    if action == "admin_fleet":
        page.get_by_role("button", name="Fleet & simulation").click()
        page.get_by_test_id(f"fleet-{bus_id}").wait_for()
    if action == "moderation":
        page.get_by_role("button", name="Reports").click()
        page.get_by_label("Search reports").wait_for()
    if action == "overview":
        page.get_by_test_id("kpi-priority").wait_for()
        page.wait_for_timeout(2500)
    page.evaluate("window.scrollTo(0, 0)") if action not in ("interchange", "navigator", "map3d", "guide3d") else None
    if action in ("navigator", "map3d", "guide3d"):
        page.locator(".walk-leg-panel").first.scroll_into_view_if_needed()
    page.evaluate(LABEL_JS, scene["label"])
    page.mouse.move(VIEW["width"] * 0.62, VIEW["height"] * 0.55)
    page.wait_for_timeout(500)

    # ---- the scene itself
    offset = time.monotonic() - started
    s = Scene(page, scene["duration"])
    handlers = {
        "home": lambda: act_home(s, page), "needs": lambda: act_needs(s, page), "plan": lambda: act_plan(s, page),
        "interchange": lambda: act_interchange(s, page), "navigator": lambda: act_navigator(s, page),
        "map3d": lambda: act_map3d(s, page), "guide3d": lambda: act_guide3d(s, page),
        "location": lambda: act_location(s, page, context), "buses": lambda: act_buses(s, page),
        "admin_fleet": lambda: act_admin_fleet(s, page, bus_id), "passenger_update": lambda: act_passenger_update(s, page, bus_id),
        "report": lambda: act_report(s, page), "moderation": lambda: act_moderation(s, page), "overview": lambda: act_overview(s, page),
    }
    try:
        handlers[action]()
    except Exception as error:  # keep the take; the remaining time shows the current state
        print(f"  ! {scene['id']}: {error}")
    s.finish()
    video = page.video
    context.close()
    raw = Path(video.path())
    target = CLIPS / f"{scene['id']}.webm"
    shutil.move(str(raw), target)
    scene["clip"] = target
    scene["clipOffset"] = round(offset, 3)
    print(f"  recorded {scene['id']}: offset {offset:.1f}s, scene {scene['duration']:.1f}s")


def record_all():
    CLIPS.mkdir(parents=True, exist_ok=True)
    api("/api/simulation/control?action=start", {})
    api("/api/simulation/control?action=1", {})
    buses = api("/api/transport/buses")["buses"]
    bus_id = next(bus["id"] for bus in buses if bus["service"] == "D1")
    api("/api/simulation/scenario", {"type": "CLEAR_BUS", "busId": bus_id})
    # warm the walking-route cache so the on-camera plans are quick
    for origin, destination in (("Tampines Mall", "MacPherson Community Club"), ("Rochor MRT", "Kallang MRT")):
        api("/api/journey/plan", {"origin": origin, "destination": destination, "departureTime": "Now",
                                  "profile": {"walkingDistance": 700, "maxContinuousWalk": 700, "maxTotalWalk": 1200}})
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        render_cards(browser)
        only = next((arg.split("=", 1)[1].split(",") for arg in sys.argv if arg.startswith("--only=")), None)
        for scene in SCENES:
            if scene["kind"] == "app" and (only is None or scene["id"] in only):
                if scene["action"] == "buses":
                    api("/api/simulation/control?action=4", {})
                record(browser, scene, bus_id)
                if scene["action"] == "buses":
                    api("/api/simulation/control?action=1", {})
        browser.close()
    api("/api/simulation/scenario", {"type": "CLEAR_BUS", "busId": bus_id})
    previous = json.loads((OUT / "clip_offsets.json").read_text()) if (OUT / "clip_offsets.json").exists() else {}
    previous.update({s["id"]: s["clipOffset"] for s in SCENES if s.get("clipOffset") is not None})
    (OUT / "clip_offsets.json").write_text(json.dumps(previous))


# ----------------------------------------------------------------------------- render
def render():
    offsets = json.loads((OUT / "clip_offsets.json").read_text())
    segments = []
    for index, scene in enumerate(SCENES):
        duration = scene["duration"]
        segment = CLIPS / f"seg-{index:02}.mp4"
        fade = f"fade=t=in:st=0:d=0.35,fade=t=out:st={duration - 0.35:.2f}:d=0.35"
        if scene["kind"] == "card":
            zoom = f"scale=2112:1188,zoompan=z='min(1+0.0006*on,1.09)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d={int(duration * FPS) + 5}:s={W}x{H}:fps={FPS}"
            ffmpeg("-loop", "1", "-i", CARDS / f"{scene['id']}.png", "-t", f"{duration:.2f}", "-vf", f"{zoom},{fade},format=yuv420p",
                   "-r", FPS, "-c:v", "libx264", "-preset", "medium", "-crf", "18", segment)
        else:
            ffmpeg("-ss", f"{offsets[scene['id']]:.2f}", "-i", CLIPS / f"{scene['id']}.webm", "-t", f"{duration:.2f}",
                   "-vf", f"scale={W}:{H}:flags=lanczos,fps={FPS},tpad=stop_mode=clone:stop_duration=3,trim=duration={duration:.2f},{fade},format=yuv420p",
                   "-an", "-c:v", "libx264", "-preset", "medium", "-crf", "18", segment)
        segments.append(segment)
        # matching audio: lead-in silence + voice, padded to the exact scene length
        ffmpeg("-i", scene["voice"], "-af", f"adelay={int(LEAD_IN * 1000)}|{int(LEAD_IN * 1000)},apad,atrim=0:{duration:.3f}",
               "-ar", "48000", "-ac", "2", CLIPS / f"seg-{index:02}.wav")
    (CLIPS / "video.txt").write_text("".join(f"file '{p.name}'\n" for p in segments))
    (CLIPS / "audio.txt").write_text("".join(f"file 'seg-{i:02}.wav'\n" for i in range(len(SCENES))))
    ffmpeg("-f", "concat", "-safe", "0", "-i", "video.txt", "-c", "copy", "video.mp4", cwd=CLIPS)
    ffmpeg("-f", "concat", "-safe", "0", "-i", "audio.txt", "-c", "copy", "voice.wav", cwd=CLIPS)

    captions, start = [], 0.0
    for scene in SCENES:
        captions += scene_captions(scene, start)
        start += scene["duration"]
    srt = "\n".join(f"{i}\n{srt_time(c['start'])} --> {srt_time(c['end'])}\n{c['text']}\n" for i, c in enumerate(captions, 1))
    (OUT / "MOBILINK-WFEO-2027.srt").write_text(srt, encoding="utf-8")
    shutil.copy(OUT / "MOBILINK-WFEO-2027.srt", CLIPS / "captions.srt")

    music = ROOT / "output" / "original_ambient_music.wav"
    style = "FontName=Segoe UI,FontSize=15,Bold=1,PrimaryColour=&H00FFFFFF,BackColour=&H96183129,BorderStyle=4,Outline=6,Shadow=0,MarginV=22,Alignment=2"
    inputs = ["-i", "video.mp4", "-i", "voice.wav"]
    if music.exists():
        inputs += ["-stream_loop", "-1", "-i", str(music)]
        audio = "[1:a]volume=1.0[v];[2:a]volume=0.07,afade=t=out:st={:.2f}:d=3[m];[v][m]amix=inputs=2:duration=first:normalize=0[a]".format(start - 3)
    else:
        audio = "[1:a]anull[a]"
    ffmpeg(*inputs, "-filter_complex", f"[0:v]subtitles=captions.srt:force_style='{style}'[vout];{audio}",
           "-map", "[vout]", "-map", "[a]", "-c:v", "libx264", "-preset", "medium", "-crf", "19", "-pix_fmt", "yuv420p",
           "-c:a", "aac", "-b:a", "192k", "-t", f"{start:.2f}", "-movflags", "+faststart", "final.mp4", cwd=CLIPS)
    final = OUT / "MOBILINK-WFEO-2027.mp4"
    shutil.move(str(CLIPS / "final.mp4"), final)
    print(f"Finished {final} ({start:.1f} s)")


def main():
    OUT.mkdir(exist_ok=True); VOICE.mkdir(exist_ok=True)
    for scene in SCENES:
        asyncio.run(synth(scene))
    total = sum(scene["duration"] for scene in SCENES)
    print(f"Narration plan: {total:.1f} s across {len(SCENES)} scenes")
    for scene in SCENES:
        print(f"  {scene['id']:<18} {scene['duration']:5.1f}s")
    if total > MAX_TOTAL:
        sys.exit(f"Too long ({total:.1f}s > {MAX_TOTAL}s): shorten narration or raise VOICE_RATE.")
    if "--voice-only" in sys.argv:
        return
    if "--skip-record" not in sys.argv:
        record_all()
    render()


if __name__ == "__main__":
    main()
