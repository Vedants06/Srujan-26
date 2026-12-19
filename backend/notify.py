"""Phone alerts for high and critical alerts (PRD UI9): WhatsApp (Meta Cloud API) and/or Telegram.

Each channel is on only when its settings are in .env; with none set, nothing is sent and nothing breaks.

  WhatsApp : WHATSAPP_ACCESS_TOKEN (older name WHATSAPP_TOKEN also works), WHATSAPP_PHONE_NUMBER_ID,
             WHATSAPP_TO=919812345678:mr,919898765432:hi   (language per number: en / hi / mr, default en)
             optional WHATSAPP_TEMPLATE (approved template name), WHATSAPP_WABA_ID, WHATSAPP_API_VERSION.
  Telegram : TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID (English)

An alert is built from structured fields (problem, place, severity, loss rate, ₹ per day, action, what to do,
time) translated into the recipient's language. With WHATSAPP_TEMPLATE set it goes as that approved template
(delivered any time). If Meta refuses it, e.g. still pending, the same layout goes as plain text, which WhatsApp
only delivers within 24 h of the recipient's last message to the business number.

  python notify.py                     test alert to every number + template approval status
  python notify.py --all-langs         test alert in English, Hindi and Marathi to every number
  python notify.py --create-templates  submit the alert template and the two water-quality notices, each in all three languages, to Meta for approval
  python notify.py --quality           print the water-quality notices in English, Hindi and Marathi (nothing is sent)
"""
import json
import os
import queue
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
import urllib.error
import urllib.request

from brain import TARIFF_PER_KL

NOTIFY = {"critical", "high"}
TIMEOUT_S = 8                                # one HTTP call; a phone alert must not hang on a slow link
_bad_templates = {}                         # (template, language) -> when Meta last said it does not exist / is not approved yet
BAD_TTL_S = 600                             # until approved, go straight to plain text instead of failing first on every message
API = "https://graph.facebook.com"
KEYS = ("TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "WHATSAPP_ACCESS_TOKEN", "WHATSAPP_TOKEN", "WHATSAPP_PHONE_NUMBER_ID", "WHATSAPP_TO",
        "WHATSAPP_API_VERSION", "WHATSAPP_TEMPLATE", "WHATSAPP_WABA_ID")
sent = []                                   # every message we queued (checks read this)
_q = queue.Queue()
_worker = None

# ---- wording ------------------------------------------------------------------------------------
# Template body: *bold* labels, one fact per line. {{n}} = the n-th field from fields().
BODY = {
    "en": "🚨 *PureIT water alert*\n\n*Problem:* {{1}}\n*Where:* {{2}}\n*Severity:* {{3}}\n"
          "*Water wasted:* {{4}} litres/min (about ₹{{5}} per day)\n*Action taken:* {{6}}\n*What to do:* {{7}}\n\n"
          "Detected at {{8}}. Open the PureIT dashboard for live details.",
    "hi": "🚨 *PureIT जल चेतावनी*\n\n*समस्या:* {{1}}\n*स्थान:* {{2}}\n*गंभीरता:* {{3}}\n"
          "*बर्बाद हो रहा पानी:* {{4}} लीटर/मिनट (लगभग ₹{{5}} प्रति दिन)\n*की गई कार्रवाई:* {{6}}\n*क्या करें:* {{7}}\n\n"
          "{{8}} बजे पता चला। पूरी जानकारी के लिए PureIT डैशबोर्ड खोलें।",
    "mr": "🚨 *PureIT पाणी इशारा*\n\n*समस्या:* {{1}}\n*ठिकाण:* {{2}}\n*तीव्रता:* {{3}}\n"
          "*वाया जाणारे पाणी:* {{4}} लिटर/मिनिट (दररोज सुमारे ₹{{5}})\n*केलेली कारवाई:* {{6}}\n*काय करावे:* {{7}}\n\n"
          "{{8}} वाजता आढळले. संपूर्ण माहितीसाठी PureIT डॅशबोर्ड उघडा.",
}
LANGS = tuple(BODY)
WORDS = {
    "problem": {
        "burst":    {"en": "Pipe burst", "hi": "पाइप फट गया", "mr": "पाइप फुटला"},
        "leak":     {"en": "Hidden pipe leak", "hi": "पाइप में छिपा रिसाव", "mr": "पाइपमध्ये छुपी गळती"},
        "overflow": {"en": "Tank overflowing", "hi": "टंकी ओवरफ़्लो हो रही है", "mr": "टाकी ओसंडून वाहत आहे"},
        "tank_low": {"en": "Tank almost empty", "hi": "टंकी लगभग खाली", "mr": "टाकी जवळजवळ रिकामी"},
    },
    "severity": {"critical": {"en": "CRITICAL", "hi": "अति गंभीर", "mr": "अति गंभीर"},
                 "high": {"en": "High", "hi": "उच्च", "mr": "उच्च"}},
    "todo": {
        "burst":    {"en": "Send the repair team. Reopen the valve only after the repair.",
                     "hi": "मरम्मत टीम भेजें। मरम्मत के बाद ही वाल्व दोबारा खोलें।",
                     "mr": "दुरुस्ती पथक पाठवा. दुरुस्तीनंतरच व्हॉल्व्ह पुन्हा उघडा."},
        "leak":     {"en": "Walk along the pipe and look for wet ground or seepage.",
                     "hi": "पाइप के रास्ते पर गीली ज़मीन या रिसाव देखें।",
                     "mr": "पाइपच्या मार्गावर ओली जमीन किंवा पाझर तपासा."},
        "overflow": {"en": "Fix the tank's float valve, then reopen the inlet valve.",
                     "hi": "टंकी का फ्लोट वाल्व ठीक करें, फिर इनलेट वाल्व खोलें।",
                     "mr": "टाकीचा फ्लोट व्हॉल्व्ह दुरुस्त करा, मग इनलेट व्हॉल्व्ह उघडा."},
        "tank_low": {"en": "Check the inlet valve and supply. Save water until the tank refills.",
                     "hi": "इनलेट वाल्व और सप्लाई जाँचें। टंकी भरने तक पानी बचाएँ।",
                     "mr": "इनलेट व्हॉल्व्ह आणि पुरवठा तपासा. टाकी भरेपर्यंत पाणी वाचवा."},
        "other":    {"en": "Open the dashboard and check the alert.", "hi": "डैशबोर्ड खोलकर चेतावनी देखें।",
                     "mr": "डॅशबोर्ड उघडून इशारा पाहा."},
    },
    "building": {"Hostel A": {"hi": "हॉस्टल A", "mr": "वसतिगृह A"}, "Hostel B": {"hi": "हॉस्टल B", "mr": "वसतिगृह B"},
                 "Canteen": {"hi": "कैंटीन", "mr": "कॅन्टीन"}, "Academic 1": {"hi": "शैक्षणिक भवन 1", "mr": "शैक्षणिक इमारत 1"},
                 "Academic 2": {"hi": "शैक्षणिक भवन 2", "mr": "शैक्षणिक इमारत 2"}, "Workshop": {"hi": "वर्कशॉप", "mr": "कार्यशाळा"}},
    "place": {"trunk": {"en": "Main trunk pipe", "hi": "मुख्य पाइपलाइन", "mr": "मुख्य पाइपलाइन"},
              "zone":  {"en": "Zone {z} pipe", "hi": "ज़ोन {z} की पाइप", "mr": "झोन {z} ची पाइप"},
              "service": {"en": "{b} supply pipe", "hi": "{b} की सप्लाई पाइप", "mr": "{b}ची पुरवठा पाइप"},
              "tank": {"en": "{b} tank", "hi": "{b} की टंकी", "mr": "{b}ची टाकी"}},
    "action": {"valve": {"en": "Closed valve {v} automatically", "hi": "वाल्व {v} अपने आप बंद किया गया",
                         "mr": "व्हॉल्व्ह {v} आपोआप बंद केला"},
               "pump": {"en": "Stopped pump {v} automatically", "hi": "पंप {v} अपने आप बंद किया गया",
                        "mr": "पंप {v} आपोआप बंद केला"},
               "none": {"en": "None yet, please inspect on site", "hi": "अभी कोई नहीं, कृपया मौके पर जाँच करें",
                        "mr": "अद्याप काहीही नाही, कृपया जागेवर तपासणी करा"}},
}


def _bname(name, lang):
    out = name if lang == "en" else WORDS["building"].get(name, {}).get(lang, name)
    # Marathi joins "ची" to a Devanagari word ("कॅन्टीनची") but not to a Latin letter/digit ("वसतिगृह A ची")
    return out + " " if lang == "mr" and out[-1].isascii() else out


def place(a, lang):
    from brain import BLD
    loc = a["location"]
    P = WORDS["place"]
    if loc == "T1":
        return P["trunk"][lang]
    if loc in ("ZA", "ZB"):
        return P["zone"][lang].format(z=loc[1])
    if loc.startswith("S") and loc[1:] in BLD:
        return P["service"][lang].format(b=_bname(BLD[loc[1:]]["name"], lang))
    if loc in BLD:
        return P["tank"][lang].format(b=_bname(BLD[loc]["name"], lang))
    return a["location_name"]


def fields(a, lang="en"):
    """The 8 template fields for alert `a`, in `lang`. Template rules: never empty, no new lines/tabs/4+ spaces."""
    rate = max(0.0, a.get("rate", 0.0))
    m = re.search(r"\b(V-\w+|P\d)\b", a.get("action") or "")
    act = WORDS["action"]["none"][lang] if not m else \
        WORDS["action"]["pump" if m.group(1).startswith("P") else "valve"][lang].format(v=m.group(1))
    kind = a["type"] if a["type"] in WORDS["problem"] else None
    vals = [WORDS["problem"][kind][lang] if kind else a["explanation"],
            place(a, lang),
            WORDS["severity"].get(a["severity"], {}).get(lang, a["severity"]),
            f"{rate:.0f}",
            f"{rate * 1440 / 1000 * TARIFF_PER_KL:,.0f}",
            act,
            WORDS["todo"][kind or "other"][lang],
            a["start"][11:16]]
    return [" ".join(str(v).split())[:300] or "-" for v in vals]


def render(a, lang="en"):
    """The same layout as the template, as plain text (fallback, Telegram, checks)."""
    vals = fields(a, lang)
    return re.sub(r"\{\{(\d)\}\}", lambda m: vals[int(m.group(1)) - 1], BODY[lang])


def text(a):
    return render(a, "en")


# ---- sending --------------------------------------------------------------------------------------
def _token():
    return os.environ.get("WHATSAPP_ACCESS_TOKEN") or os.environ.get("WHATSAPP_TOKEN")


def recipients():
    """WHATSAPP_TO entries -> [(number, lang)]. '919812345678:mr' -> Marathi; no suffix -> English."""
    out = []
    for item in os.environ.get("WHATSAPP_TO", "").split(","):
        num, _, lang = item.strip().partition(":")
        if num:
            out.append((num.strip().lstrip("+"), lang.strip() if lang.strip() in LANGS else "en"))
    return out


def requests(a, langs=None):
    """The HTTP requests one alert turns into. Each item is a list of alternatives, tried in order until one
    succeeds (WhatsApp: approved template first, then the same text). Pure: no network."""
    e = os.environ.get
    out = []
    if _token() and e("WHATSAPP_PHONE_NUMBER_ID"):
        url = f"{API}/{e('WHATSAPP_API_VERSION', 'v26.0')}/{e('WHATSAPP_PHONE_NUMBER_ID')}/messages"
        hdr = {"Authorization": f"Bearer {_token()}", "Content-Type": "application/json"}
        for to, lang in recipients():
            for lg in langs or [lang]:
                tries = []
                if e("WHATSAPP_TEMPLATE") and not _template_off(e("WHATSAPP_TEMPLATE"), lg):
                    tpl = dict(name=e("WHATSAPP_TEMPLATE"), language=dict(code=lg), components=[dict(
                        type="body", parameters=[dict(type="text", text=v) for v in fields(a, lg)])])
                    tries.append(urllib.request.Request(url, headers=hdr, data=json.dumps(
                        dict(messaging_product="whatsapp", to=to, type="template", template=tpl)).encode()))
                tries.append(urllib.request.Request(url, headers=hdr, data=json.dumps(
                    dict(messaging_product="whatsapp", to=to, type="text", text=dict(body=render(a, lg)))).encode()))
                out.append(tries)
    if e("TELEGRAM_BOT_TOKEN") and e("TELEGRAM_CHAT_ID"):
        out.append([urllib.request.Request(
            f"https://api.telegram.org/bot{e('TELEGRAM_BOT_TOKEN')}/sendMessage",
            data=json.dumps(dict(chat_id=e("TELEGRAM_CHAT_ID"), text=render(a, "en"))).encode(),
            headers={"Content-Type": "application/json"})])
    return out


def _template_off(name, lang):
    t = _bad_templates.get((name, lang))
    return bool(t) and time.time() - t < BAD_TTL_S


def deliver(tries):
    """Try each alternative until one is accepted. -> list of (kind, ok, reply)."""
    log = []
    for req in tries:
        ok, reply = _send(req)
        log.append(("template" if b'"template"' in req.data else "text", ok, reply))
        if not ok and b'"template"' in req.data and '"code":132' in reply:       # not found / not approved / paused: stop trying it for a while
            try:
                t = json.loads(req.data)["template"]
                _bad_templates[(t["name"], t["language"]["code"])] = time.time()
            except Exception:
                pass
        print(f"notify {'sent' if ok else 'refused'} {log[-1][0]}: {reply[:160]}", flush=True)   # what Meta answered, for the backend log
        if ok:
            break
    return log


def disable():
    """Checks call this so a test run never messages a real phone, even with real settings in .env."""
    for k in KEYS:
        os.environ.pop(k, None)


def channels():
    """Which channels are configured (shown at startup, never the secrets)."""
    e = os.environ.get
    return [name for name, on in (("whatsapp", _token() and e("WHATSAPP_PHONE_NUMBER_ID") and recipients()),
                                  ("telegram", e("TELEGRAM_BOT_TOKEN") and e("TELEGRAM_CHAT_ID"))) if on]


def _send(req, retries=1):
    """-> (ok, short reply). Never raises: a failed phone alert must never break the twin.
    Network blips (DNS, timeouts) are retried; a refusal from the service (HTTP error) is not."""
    host = req.full_url.split("/")[2]
    for attempt in range(retries + 1):
        try:
            return True, f"{host}: {urllib.request.urlopen(req, timeout=TIMEOUT_S).read()[:300].decode(errors='replace')}"
        except urllib.error.HTTPError as ex:
            return False, f"{host}: {ex} {ex.read()[:300].decode(errors='replace')}"
        except Exception as ex:
            if attempt == retries:
                return False, f"{host}: {ex}"
            time.sleep(1)


def _work():
    while True:
        a = _q.get()
        batch = quality_requests(*a["_notice"]) if "_notice" in a else requests(a)
        # every recipient at once, so three numbers take as long as one
        with ThreadPoolExecutor(max_workers=max(1, min(8, len(batch)))) as pool:
            for log in pool.map(deliver, batch):
                if not log[-1][1]:
                    print("notify failed:", log, flush=True)


def alert(a):
    """a: brain.public() alert plus its current `rate`. Queues it for high/critical ones only."""
    global _worker
    if a["severity"] not in NOTIFY:
        return False
    sent.append(text(a))
    if channels():
        if _worker is None:
            _worker = threading.Thread(target=_work, daemon=True)
            _worker.start()
        _q.put(a)
    return True


# ---- water-quality notices for the community ------------------------------------------------------------
# Sent when the source-water check closes the V-Q valve ("notice") and when it reopens ("clear"). Plain words, no jargon:
# what is wrong, what we did, what to do. One number per language in WHATSAPP_TO (e.g. 91...:en,91...:mr,91...:hi).
QBODY = {
    "notice": {
        "en": "💧 *Water notice: do not drink the tap water*\n\n*Why:* {{1}}\n*What we did:* stopped the incoming water\n"
              "*What to do:* drink bottled or stored clean water\n\n_Checked at {{2}}. We will message you when the water is good again._",
        "hi": "💧 *पानी की सूचना: नल का पानी न पिएँ*\n\n*कारण:* {{1}}\n*हमने क्या किया:* आने वाला पानी रोक दिया है\n"
              "*आप क्या करें:* बोतल का या रखा हुआ साफ़ पानी पिएँ\n\n_{{2}} बजे जाँच हुई। पानी ठीक होने पर हम फिर संदेश भेजेंगे।_",
        "mr": "💧 *पाण्याची सूचना: नळाचे पाणी पिऊ नका*\n\n*कारण:* {{1}}\n*आम्ही काय केले:* येणारे पाणी थांबवले आहे\n"
              "*तुम्ही काय करावे:* बाटलीतले किंवा साठवलेले स्वच्छ पाणी प्या\n\n_{{2}} वाजता तपासणी झाली. पाणी पुन्हा चांगले झाले की आम्ही संदेश पाठवू._",
    },
    "clear": {
        "en": "✅ *Water is good again*\n\nThe water passed the check and the supply to the buildings has *restarted*.\n\n_Checked at {{1}}._",
        "hi": "✅ *पानी फिर से ठीक है*\n\nपानी जाँच में पास हो गया है और इमारतों को सप्लाई *दोबारा शुरू* हो गई है।\n\n_{{1}} बजे जाँच हुई।_",
        "mr": "✅ *पाणी पुन्हा चांगले आहे*\n\nपाणी तपासणीत पास झाले असून इमारतींना पाणीपुरवठा *पुन्हा सुरू* झाला आहे.\n\n_{{1}} वाजता तपासणी झाली._",
    },
}
QTEMPLATE = {"notice": ("WHATSAPP_NOTICE_TEMPLATE", "aquatwin_water_notice"), "clear": ("WHATSAPP_CLEAR_TEMPLATE", "aquatwin_water_clear")}
QREASON = {
    "muddy": {"en": "the incoming water is muddy", "hi": "आने वाला पानी गदला है", "mr": "येणारे पाणी गढूळ आहे"},
    "salts": {"en": "the incoming water has too many salts", "hi": "आने वाले पानी में नमक बहुत ज़्यादा है", "mr": "येणाऱ्या पाण्यात क्षार खूप जास्त आहेत"},
    "nodata": {"en": "the water sensor is not working", "hi": "पानी जाँचने वाला सेंसर काम नहीं कर रहा", "mr": "पाणी तपासणारा सेन्सर चालत नाही"},
}
_AND = {"en": " and ", "hi": " और ", "mr": " आणि "}


def quality_reason(snap, lang):
    """The failed checks of a water-quality snapshot, in simple words in `lang`."""
    r, lim = snap.get("reading", {}), snap.get("limits", {})
    keys = []
    if r.get("turbidity_ntu") is None:
        keys.append("nodata")
    elif r["turbidity_ntu"] > lim.get("turbidity_ntu", 5):
        keys.append("muddy")
    if r.get("tds_ppm", 0) > lim.get("tds_ppm", 500):
        keys.append("salts")
    return _AND[lang].join(QREASON[k][lang] for k in keys) or QREASON["muddy"][lang]


def quality_fields(kind, snap, ts, lang):
    when = ts[11:16]
    return [quality_reason(snap, lang), when] if kind == "notice" else [when]


def quality_text(kind, snap, ts, lang="en"):
    vals = quality_fields(kind, snap, ts, lang)
    return re.sub(r"\{\{(\d)\}\}", lambda m: vals[int(m.group(1)) - 1], QBODY[kind][lang])


def quality_requests(kind, snap, ts, langs=None):
    """Like requests(), for a water-quality notice: each recipient gets it in their own language."""
    e = os.environ.get
    out = []
    if _token() and e("WHATSAPP_PHONE_NUMBER_ID"):
        url = f"{API}/{e('WHATSAPP_API_VERSION', 'v26.0')}/{e('WHATSAPP_PHONE_NUMBER_ID')}/messages"
        hdr = {"Authorization": f"Bearer {_token()}", "Content-Type": "application/json"}
        key, default = QTEMPLATE[kind]
        for to, lang in recipients():
            for lg in langs or [lang]:
                tries = []
                if not _template_off(e(key, default), lg):
                    tpl = dict(name=e(key, default), language=dict(code=lg), components=[dict(
                        type="body", parameters=[dict(type="text", text=v) for v in quality_fields(kind, snap, ts, lg)])])
                    tries.append(urllib.request.Request(url, headers=hdr, data=json.dumps(
                        dict(messaging_product="whatsapp", to=to, type="template", template=tpl)).encode()))
                tries.append(urllib.request.Request(url, headers=hdr, data=json.dumps(
                    dict(messaging_product="whatsapp", to=to, type="text", text=dict(body=quality_text(kind, snap, ts, lg)))).encode()))
                out.append(tries)
    if e("TELEGRAM_BOT_TOKEN") and e("TELEGRAM_CHAT_ID"):
        out.append([urllib.request.Request(
            f"https://api.telegram.org/bot{e('TELEGRAM_BOT_TOKEN')}/sendMessage",
            data=json.dumps(dict(chat_id=e("TELEGRAM_CHAT_ID"), text=quality_text(kind, snap, ts, "en"))).encode(),
            headers={"Content-Type": "application/json"})])
    return out


def quality_notice(kind, snap, ts):
    """kind: 'notice' (V-Q closed, water not good) or 'clear' (reopened). Queues it for everyone; returns the English text."""
    global _worker
    msg = quality_text(kind, snap, ts, "en")
    sent.append(msg)
    if channels():
        if _worker is None:
            _worker = threading.Thread(target=_work, daemon=True)
            _worker.start()
        _q.put(dict(_notice=(kind, snap, ts)))
    return msg


# ---- template management (run by hand) ----------------------------------------------------------------
def _waba(path, body=None):
    e = os.environ
    req = urllib.request.Request(f"{API}/{e.get('WHATSAPP_API_VERSION', 'v26.0')}/{e['WHATSAPP_WABA_ID']}/{path}",
                                 headers={"Authorization": f"Bearer {_token()}", "Content-Type": "application/json"},
                                 data=json.dumps(body).encode() if body else None)
    return _send(req)


SAMPLE = dict(type="burst", severity="critical", location="ZA", location_name="Zone A pipe", rate=500.0,
              action="Closed valve V-A automatically", start="2026-12-18T10:05:00",
              explanation="Zone A pipe: sudden loss of 500 L/min. Pipe burst.")


QSAMPLE = dict(reading=dict(tds_ppm=245, turbidity_ntu=84.2), limits=dict(tds_ppm=500, turbidity_ntu=5))


def create_templates(name):
    for lang in LANGS:
        body = dict(name=name, language=lang, category="UTILITY", components=[dict(
            type="BODY", text=BODY[lang], example=dict(body_text=[fields(SAMPLE, lang)]))])
        print(lang, *_waba("message_templates", body))
    for kind, (key, default) in QTEMPLATE.items():     # the two water-quality notices
        for lang in LANGS:
            body = dict(name=os.environ.get(key, default), language=lang, category="UTILITY", components=[dict(
                type="BODY", text=QBODY[kind][lang], example=dict(body_text=[quality_fields(kind, QSAMPLE, "2026-12-19T10:05:00", lang)]))])
            print(kind, lang, *_waba("message_templates", body))


if __name__ == "__main__":
    import sys

    import db  # noqa: F401  (loads .env)
    sys.stdout.reconfigure(encoding="utf-8")
    if not channels() and "--quality" not in sys.argv:
        raise SystemExit("No channel configured: set WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID and WHATSAPP_TO in .env")
    name = os.environ.get("WHATSAPP_TEMPLATE")
    if "--quality" in sys.argv:
        for kind in QBODY:
            for lang in LANGS:
                print(f"--- {kind} / {lang}\n{quality_text(kind, QSAMPLE, '2026-12-19T10:05:00', lang)}\n")
        raise SystemExit
    if "--create-templates" in sys.argv:
        create_templates(name or "aquatwin_alert")
        raise SystemExit
    print("channels:", ", ".join(channels()), "| recipients:", recipients())
    if name and os.environ.get("WHATSAPP_WABA_ID"):
        print("template status:", _waba(f"message_templates?name={name}&fields=name,language,status,rejected_reason")[1])
    test = {**SAMPLE, "location_name": "Zone A pipe (TEST)"}
    for tries in requests(test, list(LANGS) if "--all-langs" in sys.argv else None):
        for kind, ok, reply in deliver(tries):
            print(f"{'OK  ' if ok else 'FAIL'} {kind:<8} {reply[:160]}")
