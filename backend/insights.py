"""Insights (PRD §8.4, A1–A6): forecast + accuracy, recommendations, water-saving scores, supply index.

Fed the same readings as the brain, one tick at a time. Everything is computed from meter readings only.
"""
from collections import defaultdict, deque
from datetime import timedelta
from statistics import mean, pstdev

import network as N
from brain import BLD, SEGMENTS, TARIFF_PER_KL

DT = N.DT_MIN
TICKS_DAY = 24 * 60 // DT
NORM_LPCD = {"residential": 135, "academic": 45, "canteen": 15, "workshop": 50}   # Indian design norms used in network.py
WATER_TYPES = {"leak", "burst", "overflow", "night_flow", "waste"}


def rupees(litres):
    return round(litres / 1000 * TARIFF_PER_KL, 2)


class Insights:
    def __init__(self):
        self.hourly = defaultdict(list)                 # building / "M0" -> [(hour_start, mean L/min)]
        self._acc = defaultdict(list)
        self._hour = None
        self.served = {b["id"]: deque(maxlen=TICKS_DAY) for b in N.BUILDINGS}   # (consumption, normal) per tick

    def observe(self, ts, r, brain):
        hour = ts.replace(minute=0)
        if self._hour is not None and hour != self._hour:
            for k, v in self._acc.items():
                self.hourly[k].append((self._hour, mean(v)))
            self._acc.clear()
        self._hour = hour
        for b in N.BUILDINGS:
            c = r["C" + b["id"]]
            if c is not None:
                self._acc[b["id"]].append(c)
                normal = brain.baseline("C" + b["id"], ts)
                if normal is not None:
                    self.served[b["id"]].append((c, normal))
        if r["M0"] is not None:
            self._acc["M0"].append(r["M0"])

    # ---- A1/A2 forecast ----------------------------------------------------
    def series(self, key):
        if key == "campus":
            parts = [dict(self.hourly[b["id"]]) for b in N.BUILDINGS]
            return [(h, sum(p.get(h, 0) for p in parts)) for h, _ in self.hourly[N.BUILDINGS[0]["id"]]]
        return list(self.hourly[key])

    @staticmethod
    def _fit(hist, days=14):
        """Profile (weekday/weekend x hour) x linear trend over the last `days` days. -> predict(hour_dt), resid sd."""
        hist = hist[-days * 24:]
        prof = defaultdict(list)
        for h, v in hist:
            prof[(h.weekday() >= 5, h.hour)].append(v)
        prof = {k: mean(v) for k, v in prof.items()}
        daily = defaultdict(float)
        expect = defaultdict(float)
        for h, v in hist:
            daily[h.date()] += v
            expect[h.date()] += prof[(h.weekday() >= 5, h.hour)]
        days_ = sorted(daily)
        x = [(d - days_[-1]).days for d in days_]
        y = [daily[d] / expect[d] for d in days_]                  # each day's level vs its usual pattern
        mx, my = mean(x), mean(y)
        sxx = sum((a - mx) ** 2 for a in x)
        slope = sum((a - mx) * (b - my) for a, b in zip(x, y)) / sxx if sxx else 0.0
        level = lambda d: my + slope * ((d - days_[-1]).days - mx)  # noqa: E731

        def predict(h):
            return max(0.0, prof.get((h.weekday() >= 5, h.hour), 0.0) * level(h.date()))
        sd = pstdev([v - predict(h) for h, v in hist]) if len(hist) > 1 else 0.0
        return predict, sd, slope

    def forecast(self, key="campus", days=7):
        hist = self.series(key)
        if len(hist) < 14 * 24:
            return None
        predict, sd, slope = self._fit(hist)
        start = hist[-1][0] + timedelta(hours=1)
        hours = [start + timedelta(hours=k) for k in range(days * 24)]
        pts = [dict(ts=h.isoformat(), value=round(predict(h), 2), lo=round(max(0, predict(h) - 1.96 * sd), 2),
                    hi=round(predict(h) + 1.96 * sd, 2)) for h in hours]
        nxt = sum(p["value"] for p in pts) * 60
        last = sum(v for _, v in hist[-days * 24:]) * 60
        daily, n = defaultdict(float), defaultdict(int)
        for p in pts:
            daily[p["ts"][:10]] += p["value"] * 60
            n[p["ts"][:10]] += 1
        return dict(key=key, hourly=pts,
                    daily=[dict(date=d, litres=round(v)) for d, v in sorted(daily.items()) if n[d] == 24],
                    next_7d_litres=round(nxt), last_7d_litres=round(last),
                    change_pct=round(100 * (nxt - last) / last, 1) if last else None,
                    trend_pct_per_week=round(700 * slope, 1), mape_daily_pct=self.mape(key))

    def mape(self, key="campus", days=7):
        """Backtest: fit on data up to a week ago, forecast that week, compare daily totals (%)."""
        hist = self.series(key)
        if len(hist) < (14 + days) * 24:
            return None
        train, test = hist[:-days * 24], hist[-days * 24:]
        predict, _, _ = self._fit(train)
        act, pred = defaultdict(float), defaultdict(float)
        for h, v in test:
            act[h.date()] += v
            pred[h.date()] += predict(h)
        return round(100 * mean(abs(pred[d] - act[d]) / act[d] for d in act if act[d] > 0), 1)

    # ---- historical consumption patterns (PS03: "analyse historical consumption patterns") -------
    def patterns(self, days=30):
        """What the last `days` whole days of consumption say, per building and for the campus."""
        bids = [b["id"] for b in N.BUILDINGS]
        daily, by_hour, n_hour, wk, we, night = {}, {}, {}, {}, {}, {}
        for i in bids:
            per_day = defaultdict(list)
            for h, v in self.hourly[i]:
                per_day[h.date()].append((h, v))
            whole = sorted(d for d, rows in per_day.items() if len(rows) == 24)[-days:]
            daily[i] = {d: sum(v for _, v in per_day[d]) * 60 for d in whole}
            by_hour[i], n_hour[i] = [0.0] * 24, [0] * 24
            for d in whole:
                for h, v in per_day[d]:
                    by_hour[i][h.hour] += v
                    n_hour[i][h.hour] += 1
            by_hour[i] = [s / n if n else 0.0 for s, n in zip(by_hour[i], n_hour[i])]
            wk[i] = [v for d, v in daily[i].items() if d.weekday() < 5]
            we[i] = [v for d, v in daily[i].items() if d.weekday() >= 5]
            night[i] = mean(by_hour[i][2:4]) * 120 / mean(daily[i].values()) if daily[i] and mean(daily[i].values()) > 0 else 0.0
        dates = sorted(set().union(*[set(daily[i]) for i in bids]))
        if not dates:
            return None
        rows = []
        for b in N.BUILDINGS:
            i, d = b["id"], daily[b["id"]]
            vals = [d[x] for x in dates if x in d]
            last7, prev7 = vals[-7:], vals[-14:-7]
            peak = max(range(24), key=lambda h: by_hour[i][h])
            # norms are per working day for academic/canteen/workshop, so compare their weekday use
            basis = wk[i] if b["type"] != "residential" and wk[i] else vals
            lpcd = mean(basis) / b["occupancy"]
            rows.append(dict(id=i, name=b["name"], type=b["type"], avg_litres_day=round(mean(vals)),
                             weekday_litres=round(mean(wk[i])) if wk[i] else None,
                             weekend_litres=round(mean(we[i])) if we[i] else None,
                             peak_hour=peak, peak_lpm=round(by_hour[i][peak], 1),
                             lpcd=round(lpcd, 1), norm_lpcd=NORM_LPCD[b["type"]],
                             vs_norm_pct=round(100 * (lpcd / NORM_LPCD[b["type"]] - 1), 1),
                             night_share_pct=round(100 * night[i], 1),
                             trend_pct=round(100 * (mean(last7) / mean(prev7) - 1), 1) if prev7 and mean(prev7) > 0 else None,
                             hourly_profile=[round(x, 2) for x in by_hour[i]]))
        campus_day = [dict(date=x.isoformat(), weekend=x.weekday() >= 5,
                           **{r["id"]: round(daily[r["id"]].get(x, 0)) for r in rows}) for x in dates]
        tot = [sum(daily[i].get(x, 0) for i in bids) for x in dates]
        wk_t = [t for x, t in zip(dates, tot) if x.weekday() < 5]
        we_t = [t for x, t in zip(dates, tot) if x.weekday() >= 5]
        campus = dict(days=len(dates), avg_litres_day=round(mean(tot)), max_day=dates[tot.index(max(tot))].isoformat(),
                      max_litres=round(max(tot)), weekday_litres=round(mean(wk_t)) if wk_t else None,
                      weekend_litres=round(mean(we_t)) if we_t else None,
                      trend_pct=round(100 * (mean(tot[-7:]) / mean(tot[-14:-7]) - 1), 1) if len(tot) >= 14 and mean(tot[-14:-7]) > 0 else None)
        return dict(campus=campus, buildings=rows, daily=campus_day, findings=self._findings(campus, rows))

    @staticmethod
    def _findings(c, rows):
        """Plain-English takeaways, biggest first."""
        out = []
        if c["weekday_litres"] and c["weekend_litres"]:
            out.append(f"The campus uses {c['weekday_litres'] / 1000:.0f} kL on a weekday and {c['weekend_litres'] / 1000:.0f} kL "
                       f"on a weekend day ({100 * (c['weekend_litres'] / c['weekday_litres'] - 1):+.0f}%): weekend pumping "
                       f"and tank filling can be cut accordingly.")
        big = max(rows, key=lambda r: r["avg_litres_day"])
        out.append(f"{big['name']} is the biggest user: {big['avg_litres_day'] / 1000:.1f} kL/day, "
                   f"{100 * big['avg_litres_day'] / max(c['avg_litres_day'], 1):.0f}% of the campus.")
        over = [r for r in rows if r["vs_norm_pct"] > 5]
        if over:
            w = max(over, key=lambda r: r["vs_norm_pct"])
            out.append(f"{w['name']} uses {w['lpcd']:.0f} L per person per day, {w['vs_norm_pct']:.0f}% above the "
                       f"{w['norm_lpcd']} L norm.")
        else:
            out.append("Every building is within 5% of its litres-per-person norm.")
        peaks = defaultdict(list)
        for r in rows:
            peaks[r["peak_hour"]].append(r["name"])
        h, names = max(peaks.items(), key=lambda kv: len(kv[1]))
        out.append(f"Demand peaks at {h:02d}:00 ({', '.join(names)}): fill tanks before then to keep pressure up.")
        nights = [r for r in rows if r["type"] in ("academic", "workshop") and r["night_share_pct"] > 2]
        if nights:
            w = max(nights, key=lambda r: r["night_share_pct"])
            out.append(f"{w['name']} still uses {w['night_share_pct']:.0f}% of its daily water between 02:00 and 04:00, "
                       f"when it should be empty: check for leaks.")
        if c["trend_pct"] is not None and abs(c["trend_pct"]) >= 3:
            out.append(f"Campus use is {'up' if c['trend_pct'] > 0 else 'down'} {abs(c['trend_pct']):.0f}% "
                       f"on the week before.")
        return out

    # ---- A5 supply ---------------------------------------------------------------
    def supply_index(self):
        """Per building: water actually used / normal use over the last 24 h (1.0 = fully served)."""
        out = {}
        for i, q in self.served.items():
            norm = sum(n for _, n in q)
            out[i] = round(min(1.0, sum(c for c, _ in q) / norm), 3) if norm > 0 else None
        return out

    # ---- A6 scores -----------------------------------------------------------------
    def scores(self, brain):
        """0-100 per building and campus. Penalties: open water problems, use per person above the norm."""
        open_ = [a for a in brain.open.values() if a["type"] in WATER_TYPES]
        out = {}
        for b in N.BUILDINGS:
            i = b["id"]
            day = self.hourly[i][-24:]
            lpcd = sum(v for _, v in day) * 60 / b["occupancy"] if len(day) == 24 else None
            pen, why = 0, []
            for a in open_:
                if a["location"] in (i, b["pipe"]):
                    p = 30 if a["type"] in ("leak", "burst", "overflow") else 15 if a["type"] == "night_flow" else 10
                    pen += p
                    why.append(f"-{p} {a['type'].replace('_', ' ')}")
            if lpcd is not None and lpcd > NORM_LPCD[b["type"]]:
                p = min(30, round(100 * (lpcd / NORM_LPCD[b["type"]] - 1)))
                if p:
                    pen += p
                    why.append(f"-{p} use above norm")
            out[i] = dict(name=b["name"], score=max(0, 100 - pen), lpcd=round(lpcd, 1) if lpcd else None,
                          norm_lpcd=NORM_LPCD[b["type"]], reasons=why)
        people = sum(b["occupancy"] for b in N.BUILDINGS)
        campus = sum(out[b["id"]]["score"] * b["occupancy"] for b in N.BUILDINGS) / people
        if any(a["location"] in ("T1", "ZA", "ZB") for a in open_):
            campus -= 20
        return dict(campus=max(0, round(campus)), buildings=out)

    # ---- A3 recommendations ----------------------------------------------------------
    def recommendations(self, brain, sim):
        recs = []

        def add(kind, priority, text, building=None, litres_per_day=0.0):
            recs.append(dict(kind=kind, priority=priority, building=building, text=text,
                             litres_per_day=round(litres_per_day), rupees_per_month=rupees(litres_per_day * 30)))

        level = {b["id"]: (brain.hist["L" + b["id"]] or [None])[-1] for b in N.BUILDINGS}
        use = {b["id"]: (brain.hist["C" + b["id"]] or [None])[-1] for b in N.BUILDINGS}
        for a in sorted(brain.open.values(), key=lambda a: a["start"]):
            loc, rate = a["location"], max(0.0, a.get("rate", 0.0))
            day = rate * 1440
            if a["type"] == "leak":
                s = SEGMENTS[loc]
                add("leak", 1, f"Inspect the {s['name']}: about {rate:.0f} L/min is escaping between meter {s['up']} and "
                    f"{', '.join(s['down'])}. Walk the pipe and look for wet ground.", s.get("tank"), day)
            elif a["type"] == "burst":
                s = SEGMENTS[loc]
                hit = [b for b in N.BUILDINGS if (loc == "T1") or b["pipe"] == loc or N.ZONES[b["zone"]]["pipe"] == loc]
                left = [f"{b['name']} ~{level[b['id']] / 100 * b['tank_l'] / max(use[b['id']] or 1, 1) / 60:.0f} h"
                        for b in hit if level[b["id"]] is not None]
                add("burst", 0, f"Repair the burst on the {s['name']}; {a['action'] or 'isolate it now'}. "
                    f"Tank water left: {', '.join(left)}.", s.get("tank"))
            elif a["type"] == "overflow":
                add("overflow", 1, f"Fix the float valve in {BLD[loc]['name']}'s tank. The inlet valve "
                    f"{BLD[loc]['valve']} was closed automatically; reopen it after the repair.", loc)
            elif a["type"] in ("night_flow", "waste"):
                add(a["type"], 2, f"Check toilets and taps in {BLD[loc]['name']}: {rate:.1f} L/min more than normal "
                    f"({day:,.0f} L/day).", loc, day)
            elif a["type"] == "tank_low" and not (sim.supply_limit and not sim.fair):   # else: fair_supply rec says it
                add("tank_low", 1, f"{BLD[loc]['name']} tank is at {level[loc] or 0:.0f}%. Check its inlet valve "
                    f"and supply.", loc)
            elif a["type"] == "sensor_fault":
                add("sensor", 3, f"Repair or replace sensor {loc if loc in N.SENSOR_BY_ID else ', '.join(a['sensors'])} "
                    f"({a['location_name']}); its readings are being ignored.")

        idx = self.supply_index()
        known = {k: v for k, v in idx.items() if v is not None}
        if sim.supply_limit and known:
            worst = min(known, key=known.get)
            if sim.fair:
                add("fair_supply", 2, f"Fair supply is on: every building gets about the same share. "
                    f"Lowest is {BLD[worst]['name']} at {known[worst]:.0%} of normal use.", worst)
            elif known[worst] < 0.9:
                dry = [BLD[a["location"]]["name"] for a in brain.open.values() if a["type"] == "tank_low"]
                add("fair_supply", 1, f"{BLD[worst]['name']} is at the end of the line and gets only {known[worst]:.0%} "
                    f"of the water it needs" + (f"; tanks low in {', '.join(dry)}" if dry else "") +
                    ". Turn on fair supply to share the shortage evenly.", worst)

        last = {b["id"]: sum(v for _, v in self.hourly[b["id"]][-24:]) * 60 for b in N.BUILDINGS}
        total = sum(last.values())
        if total:
            big = max(last, key=last.get)
            add("fixtures", 3, f"{BLD[big]['name']} uses {100 * last[big] / total:.0f}% of campus water "
                f"({last[big] / 1000:.1f} kL/day). Low-flow taps and aerators (~20% less) would save "
                f"{0.2 * last[big] / 1000 * 30:.0f} kL a month.", big, 0.2 * last[big])

        m0 = self.hourly["M0"][-7 * 24:]
        vol = sum(v for _, v in m0)
        if vol:
            peak = sum(v for h, v in m0 if 6 <= h.hour < 10) / vol
            add("tank_schedule", 3, f"{peak:.0%} of all pumping happens in the 06:00-10:00 peak. Pre-fill tanks "
                f"between 23:00 and 05:00 to move that load off-peak and keep morning pressure up.")

        nights = {b["id"]: brain.night_floor(b["id"]) for b in N.BUILDINGS if b["type"] == "residential"}
        per_cap = {i: v / BLD[i]["occupancy"] for i, v in nights.items() if v}
        if len(per_cap) >= 2:
            avg = mean(per_cap.values())
            for i, v in per_cap.items():
                if v > 1.15 * avg:
                    extra = (v - avg) * BLD[i]["occupancy"] * 1440
                    add("night_use", 2, f"{BLD[i]['name']}'s night use per person is {100 * (v / avg - 1):.0f}% above "
                        f"the other hostels. Check flush valves.", i, extra)

        return sorted(recs, key=lambda r: (r["priority"], -r["rupees_per_month"]))
