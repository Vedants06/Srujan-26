// "Report" button: a one-page water report for a facility manager, printed through the browser
// (Save as PDF in the print dialog). Built from the same API the dashboard reads; no PDF library.
import { get, simMs, fmtDayHM, type Alert, type Msg } from './live'

type Patterns = { campus: { days: number; avg_litres_day: number; weekday_litres: number; weekend_litres: number },
  buildings: { name: string; avg_litres_day: number; lpcd: number; norm_lpcd: number; peak_hour: number; night_share_pct: number; trend_pct: number | null }[]; findings: string[] }
type Rec = { text: string; rupees_per_month: number }
type Nrw = { nrw_l: number; nrw_pct: number | null; input_l: number; used_l: number }
type Fc = { next_7d_litres: number; change_pct: number; mape_daily_pct: number | null; daily: { date: string; litres: number }[] }
type Scores = { campus: number; buildings: Record<string, { name: string; score: number }> }

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
const kl = (l: number) => `${(l / 1000).toLocaleString('en-IN', { maximumFractionDigits: 1 })} kL`
const rs = (x: number) => `₹${Math.round(x).toLocaleString('en-IN')}`
const opt = <T,>(p: Promise<T>) => p.catch(() => null)

export async function printReport(m: Msg | null) {
  const [pat, recs, nrw, fc, sc, alerts] = await Promise.all([
    opt(get<Patterns>('/api/patterns')), opt(get<Rec[]>('/api/recommendations')), opt(get<Nrw>('/api/nrw')),
    opt(get<Fc>('/api/forecast?building=campus')), opt(get<Scores>('/api/scores')), opt(get<Alert[]>('/api/alerts')),
  ])
  const when = m ? fmtDayHM(simMs(m.sim_time)) : ''
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>PureIT water report ${esc(when)}</title><style>
    body{font:12px/1.5 'Geist Variable',system-ui,sans-serif;color:#0B0D10;margin:28px 32px;font-variant-numeric:tabular-nums}
    h1{font-size:20px;font-weight:600;letter-spacing:-.01em;margin:0}h2{font-size:13px;font-weight:600;margin:20px 0 6px;border-bottom:1px solid #E3E6EA;padding-bottom:4px;color:#0B0D10}
    .sub{color:#6B7280}.kpis{display:grid;grid-template-columns:repeat(5,1fr);gap:8px;margin-top:12px}
    .kpis div{border:1px solid #E3E6EA;border-radius:8px;padding:8px 10px}.kpis small{display:block;color:#6B7280}.kpis b{font-size:18px;font-weight:600}
    table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:3px 5px;border-bottom:1px solid #EDEFF2}th{color:#6B7280;font-weight:500}
    td.n,th.n{text-align:right}ul,ol{margin:4px 0;padding-left:18px}li{margin-bottom:3px}.bad{color:#D03A3A;font-weight:600}
    @page{size:A4;margin:12mm}@media print{body{margin:0}}
  </style></head><body>
  <h1>PureIT water report</h1>
  <div class="sub">Campus water network · simulation time ${esc(when)} · ${pat ? `history: last ${pat.campus.days} days` : ''}</div>
  <div class="kpis">
    <div><small>Water saving score</small><b>${sc ? sc.campus : '–'}</b>/100</div>
    <div><small>Water lost (NRW), 24 h</small><b>${nrw?.nrw_pct != null ? nrw.nrw_pct + '%' : '–'}</b> ${nrw ? kl(nrw.nrw_l) : ''}</div>
    <div><small>Lost to faults</small><b>${m ? rs(m.totals.rupees_lost) : '–'}</b></div>
    <div><small>Saved by auto-response</small><b>${m ? kl(m.totals.litres_saved) : '–'}</b></div>
    <div><small>Open alerts</small><b>${m ? m.open_alerts.length : '–'}</b></div>
  </div>
  ${pat ? `<h2>Consumption by building</h2><p class="sub">Campus average ${kl(pat.campus.avg_litres_day)} a day · weekday ${kl(pat.campus.weekday_litres)} · weekend ${kl(pat.campus.weekend_litres)}</p>
  <table><tr><th>Building</th><th class="n">Per day</th><th class="n">L / person (norm)</th><th class="n">Peak</th><th class="n">02–04 h share</th><th class="n">Week trend</th><th class="n">Score</th></tr>
  ${pat.buildings.map((b) => `<tr><td>${esc(b.name)}</td><td class="n">${kl(b.avg_litres_day)}</td><td class="n ${b.lpcd > b.norm_lpcd * 1.05 ? 'bad' : ''}">${b.lpcd.toFixed(0)} (${b.norm_lpcd})</td>
    <td class="n">${String(b.peak_hour).padStart(2, '0')}:00</td><td class="n">${b.night_share_pct}%</td><td class="n">${b.trend_pct == null ? '–' : (b.trend_pct > 0 ? '+' : '') + b.trend_pct + '%'}</td>
    <td class="n">${esc(Object.values(sc?.buildings ?? {}).find((x) => x.name === b.name)?.score ?? '–')}</td></tr>`).join('')}</table>
  <h2>Findings</h2><ul>${pat.findings.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>` : ''}
  ${fc ? `<h2>Next 7 days</h2><p>Expected demand <b>${kl(fc.next_7d_litres)}</b> (${fc.change_pct > 0 ? '+' : ''}${fc.change_pct}% vs last week; tested error ${fc.mape_daily_pct ?? '–'}% per day).</p>
  <table><tr>${fc.daily.map((d) => `<th class="n">${esc(d.date.slice(5))}</th>`).join('')}</tr><tr>${fc.daily.map((d) => `<td class="n">${kl(d.litres)}</td>`).join('')}</tr></table>` : ''}
  ${recs?.length ? `<h2>Recommended actions</h2><ol>${recs.map((r) => `<li>${esc(r.text)}${r.rupees_per_month > 0 ? ` <b>(save ${rs(r.rupees_per_month)}/month)</b>` : ''}</li>`).join('')}</ol>` : ''}
  <h2>Alerts in this period</h2>${alerts?.length ? `<table><tr><th>Start</th><th>Type</th><th>Where</th><th>Severity</th><th class="n">Water lost</th><th class="n">Cost</th><th>Action</th><th>Status</th></tr>
  ${alerts.map((a) => `<tr><td>${esc(fmtDayHM(simMs(a.start)))}</td><td>${esc(a.type.replace(/_/g, ' '))}</td><td>${esc(a.location_name)}</td><td>${esc(a.severity)}</td>
    <td class="n">${Math.round(a.litres_lost).toLocaleString('en-IN')} L</td><td class="n">${rs(a.rupees_lost)}</td><td>${esc(a.action ?? '–')}</td><td>${esc(a.status)}</td></tr>`).join('')}</table>`
    : '<p>No alerts.</p>'}
  <p class="sub" style="margin-top:18px">Generated by PureIT from simulated sensor data. Tariff ₹25 per kL.</p>
  </body></html>`

  const f = document.createElement('iframe')
  f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0'
  document.body.appendChild(f)
  const doc = f.contentDocument!
  doc.open(); doc.write(html); doc.close()
  setTimeout(() => { f.contentWindow?.focus(); f.contentWindow?.print(); setTimeout(() => f.remove(), 1000) }, 250)
}
