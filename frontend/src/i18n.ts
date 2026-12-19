// Dashboard labels in English, Hindi and Marathi (the WhatsApp alerts already speak all three; see
// backend/notify.py, where the building and fault names come from). Text the backend writes, such as
// alert explanations, recommendations and findings, stays in English.
import { useLangState, type Lang } from './prefs'

const EN = {
  'hud.tag': 'smart water digital twin', 'hud.alerts': 'Open alerts', 'hud.calm': 'All normal', 'hud.lost': 'lost', 'hud.saved': 'saved by auto-response',
  'nav.dashboard': 'Dashboard', 'nav.campus': 'Campus', 'nav.hardware': 'Hardware', 'nav.journey': 'Data journey', 'nav.quality': 'Water quality', 'nav.combined': 'Combined circuit',
  'tab.overview': 'Overview', 'tab.patterns': 'Usage patterns', 'tab.forecast': 'Forecast & actions', 'tab.supply': 'Fair supply', 'tab.accuracy': 'Detection accuracy',
  'tool.report': 'Report', 'tool.projector': 'Projector mode', 'tool.lang': 'Language',
  'kpi.score': 'Water saving score', 'kpi.nrw': 'Water lost (NRW)', 'kpi.nrw_sub': '{l} L in 24 h · {now} L/min last hour', 'kpi.nrw_ex': 'meter {s} faulty: left out',
  'kpi.night': 'Night flow 02–04 h', 'kpi.night_sub': 'usual {usual} L/min', 'kpi.lost': 'Lost to faults', 'kpi.lost_sub': '{kl} kL saved by auto-response',
  'kpi.alerts': 'Open alerts', 'kpi.alerts_ok': 'all normal', 'kpi.alerts_sub': '{n} critical or high',
  'ban.detected': 'Detected {t}', 'ban.same': 'caught in the same 5-min reading', 'ban.after': 'caught {n} min after it started',
  'ban.onsite': 'Needs action on site', 'ban.lost': 'lost so far', 'ban.saved': 'saved by auto-response', 'ban.more': '+{n} more', 'ban.open': 'Details',
  'map.title': 'Network now', 'map.flow': 'water flowing', 'map.problem': 'problem', 'map.closed': 'valve closed', 'map.dry': 'no flow',
  'map.pump': 'Pump', 'map.on': 'ON', 'map.off': 'OFF', 'map.trunk': 'Trunk', 'map.zone': 'Zone {z}',
  'b.title': 'Buildings', 'b.people': '{n} people', 'b.zone': 'Zone {z}', 'b.use': 'Use', 'b.inlet': 'Inlet', 'b.pressure': 'Pressure', 'b.score': 'Score', 'b.tank': 'Tank',
  'st.ok': 'Normal', 'st.valve': 'Valve {v} closed', 'st.empty': 'Tank empty', 'st.low': 'Tank low', 'st.overflow': 'Overflowing',
  'st.burst': 'Burst on supply', 'st.leak': 'Leak on supply', 'st.night_flow': 'Night use', 'st.waste': 'Waste', 'st.sensor': 'Sensor fault', 'st.nopump': 'Pump off',
  'h.title': '{name}: water use and tank level', 'h.use': 'Water use (L/min)', 'h.tank': 'Tank level (%)', 'h.shade': 'Shaded = alert periods',
  'bal.title': 'Where the water went', 'bal.sub': 'last 24 h, from the meters', 'bal.in': 'Pumped in', 'bal.used': 'Used at taps', 'bal.stored': 'Into tanks', 'bal.lost': 'Lost',
  'bal.pipe': 'Pipe gap right now: {g} L/min', 'bal.month': '≈ {rs}/month',
  'p.title': 'Usage patterns', 'p.sub': 'last {d} days of history, {kl} a day on average', 'p.bar': 'Each bar is one day. The low bars are weekends ({we} vs {wk} on weekdays).',
  'p.building': 'Building', 'p.day': 'Per day', 'p.wkwe': 'Weekday / weekend', 'p.peak': 'Peak', 'p.lpcd': 'L / person', 'p.night': '02–04 h', 'p.trend': 'Week trend',
  'p.profile': 'An average day, hour by hour (L/min)', 'p.weekend': 'weekend',
  'f.title': '7-day demand forecast', 'f.campus': 'Campus', 'f.next': 'Next 7 days', 'f.vs': 'vs last week', 'f.err': 'tested error', 'f.perday': 'per day',
  'f.actual': 'Actual', 'f.pred': 'Forecast (made a week earlier)', 'f.future': 'Forecast', 'f.now': 'now', 'f.req': 'Water needed per day',
  'f.chart': 'Last week (forecast vs actual) and next week',
  'r.title': 'Recommended actions', 'r.save': 'save {rs}/month',
  'a.title': 'Detection accuracy', 'a.sub': '{n} random faults + {c} clean runs', 'a.fault': 'Fault', 'a.caught': 'Caught', 'a.time': 'Time to detect',
  'a.simple': 'Simple detector', 'a.same': 'same tick', 'a.real': 'Real alerts', 'a.false': 'False alarms / day', 'a.ours': 'PureIT', 'a.run': 'Run python benchmark.py in backend/ to measure it.',
  's.title': 'Fair supply', 's.sub': "when there isn't enough water", 's.supply': 'Supply', 's.normal': 'normal (no limit)', 's.pct': '{p}% of demand', 's.fair': 'Share fairly',
  's.measured': 'Measured: last 24 h', 's.measured_sub': 'Water actually used ÷ normal use.', 's.proj': 'Projected: next 48 h at {p}% supply', 's.proj_if': 'What if supply drops to {p}%? Next 48 h',
  's.proj_sub': 'Same demand, simulated twice. Without fair sharing, buildings at the end of the line run dry first.',
  's.unfair': 'Nearest first', 's.fairbar': 'Shared fairly', 's.worst': 'Worst-served building: {a} → {b}',
  'loading': 'Loading…',
  't.burst': 'Pipe burst', 't.leak': 'Hidden leak', 't.overflow': 'Tank overflow', 't.tank_low': 'Tank low', 't.night_flow': 'Night-time use',
  't.waste': 'Water waste', 't.sensor_fault': 'Sensor fault', 't.tap_left_open': 'Tap left open',
  'sev.critical': 'Critical', 'sev.high': 'High', 'sev.medium': 'Medium', 'sev.low': 'Low', 'sev.info': 'Info',
  'B.Hostel A': 'Hostel A', 'B.Hostel B': 'Hostel B', 'B.Canteen': 'Canteen', 'B.Academic 1': 'Academic 1', 'B.Academic 2': 'Academic 2', 'B.Workshop': 'Workshop',
}
type Key = keyof typeof EN

const HI: Partial<Record<Key, string>> = {
  'hud.tag': 'स्मार्ट जल डिजिटल ट्विन', 'hud.alerts': 'खुली चेतावनियाँ', 'hud.calm': 'सब सामान्य', 'hud.lost': 'नुकसान', 'hud.saved': 'स्वचालित कार्रवाई से बचा',
  'nav.dashboard': 'डैशबोर्ड', 'nav.campus': 'परिसर', 'nav.hardware': 'हार्डवेयर', 'nav.journey': 'डेटा का सफ़र', 'nav.quality': 'जल गुणवत्ता', 'nav.combined': 'संयुक्त सर्किट',
  'tab.overview': 'सारांश', 'tab.patterns': 'उपयोग के पैटर्न', 'tab.forecast': 'पूर्वानुमान और सुझाव', 'tab.supply': 'न्यायपूर्ण आपूर्ति', 'tab.accuracy': 'पहचान की सटीकता',
  'tool.report': 'रिपोर्ट', 'tool.projector': 'प्रोजेक्टर मोड', 'tool.lang': 'भाषा',
  'kpi.score': 'जल बचत स्कोर', 'kpi.nrw': 'व्यर्थ पानी (NRW)', 'kpi.nrw_sub': '24 घंटे में {l} L · पिछले घंटे {now} L/min', 'kpi.nrw_ex': 'मीटर {s} खराब: गिना नहीं',
  'kpi.night': 'रात का प्रवाह 02–04', 'kpi.night_sub': 'सामान्य {usual} L/min', 'kpi.lost': 'खराबी से नुकसान', 'kpi.lost_sub': 'स्वचालित कार्रवाई से {kl} kL बचा',
  'kpi.alerts': 'खुली चेतावनियाँ', 'kpi.alerts_ok': 'सब सामान्य', 'kpi.alerts_sub': '{n} गंभीर',
  'ban.detected': '{t} पर पकड़ा गया', 'ban.same': 'उसी 5 मिनट की रीडिंग में पकड़ा', 'ban.after': 'शुरू होने के {n} मिनट बाद पकड़ा',
  'ban.onsite': 'मौके पर कार्रवाई ज़रूरी', 'ban.lost': 'अब तक नुकसान', 'ban.saved': 'स्वचालित कार्रवाई से बचा', 'ban.more': '+{n} और', 'ban.open': 'विवरण',
  'map.title': 'नेटवर्क अभी', 'map.flow': 'पानी बह रहा है', 'map.problem': 'समस्या', 'map.closed': 'वाल्व बंद', 'map.dry': 'प्रवाह नहीं',
  'map.pump': 'पंप', 'map.on': 'चालू', 'map.off': 'बंद', 'map.trunk': 'मुख्य पाइप', 'map.zone': 'ज़ोन {z}',
  'b.title': 'इमारतें', 'b.people': '{n} लोग', 'b.zone': 'ज़ोन {z}', 'b.use': 'उपयोग', 'b.inlet': 'इनलेट', 'b.pressure': 'दबाव', 'b.score': 'स्कोर', 'b.tank': 'टंकी',
  'st.ok': 'सामान्य', 'st.valve': 'वाल्व {v} बंद', 'st.empty': 'टंकी खाली', 'st.low': 'टंकी कम', 'st.overflow': 'ओवरफ़्लो',
  'st.burst': 'सप्लाई पाइप फटा', 'st.leak': 'सप्लाई में रिसाव', 'st.night_flow': 'रात में उपयोग', 'st.waste': 'बर्बादी', 'st.sensor': 'सेंसर खराब', 'st.nopump': 'पंप बंद',
  'h.title': '{name}: पानी का उपयोग और टंकी स्तर', 'h.use': 'पानी का उपयोग (L/min)', 'h.tank': 'टंकी स्तर (%)', 'h.shade': 'छायांकित = चेतावनी का समय',
  'bal.title': 'पानी कहाँ गया', 'bal.sub': 'पिछले 24 घंटे, मीटरों से', 'bal.in': 'पंप से आया', 'bal.used': 'नलों पर उपयोग', 'bal.stored': 'टंकियों में', 'bal.lost': 'व्यर्थ',
  'bal.pipe': 'अभी पाइप में अंतर: {g} L/min', 'bal.month': '≈ {rs}/माह',
  'p.title': 'उपयोग के पैटर्न', 'p.sub': 'पिछले {d} दिनों का इतिहास, औसतन {kl} प्रतिदिन', 'p.bar': 'हर पट्टी एक दिन है। छोटी पट्टियाँ सप्ताहांत हैं (कार्यदिवस {wk} के मुकाबले {we})।',
  'p.building': 'इमारत', 'p.day': 'प्रतिदिन', 'p.wkwe': 'कार्यदिवस / सप्ताहांत', 'p.peak': 'चरम', 'p.lpcd': 'L / व्यक्ति', 'p.night': '02–04 घं.', 'p.trend': 'साप्ताहिक रुझान',
  'p.profile': 'औसत दिन, घंटे-दर-घंटे (L/min)', 'p.weekend': 'सप्ताहांत',
  'f.title': '7 दिन की माँग का पूर्वानुमान', 'f.campus': 'परिसर', 'f.next': 'अगले 7 दिन', 'f.vs': 'पिछले सप्ताह से', 'f.err': 'जाँची गई त्रुटि', 'f.perday': 'प्रतिदिन',
  'f.actual': 'वास्तविक', 'f.pred': 'पूर्वानुमान (एक सप्ताह पहले बना)', 'f.future': 'पूर्वानुमान', 'f.now': 'अभी', 'f.req': 'प्रतिदिन पानी की ज़रूरत',
  'f.chart': 'पिछला सप्ताह (पूर्वानुमान बनाम वास्तविक) और अगला सप्ताह',
  'r.title': 'क्या करें', 'r.save': '{rs}/माह बचाएँ',
  'a.title': 'पहचान की सटीकता', 'a.sub': '{n} यादृच्छिक खराबियाँ + {c} साफ़ रन', 'a.fault': 'खराबी', 'a.caught': 'पकड़ी गई', 'a.time': 'पकड़ने का समय',
  'a.simple': 'साधारण डिटेक्टर', 'a.same': 'उसी रीडिंग में', 'a.real': 'सही चेतावनियाँ', 'a.false': 'झूठी चेतावनियाँ / दिन', 'a.ours': 'PureIT',
  's.title': 'न्यायपूर्ण आपूर्ति', 's.sub': 'जब पानी कम हो', 's.supply': 'आपूर्ति', 's.normal': 'सामान्य (कोई सीमा नहीं)', 's.pct': 'माँग का {p}%', 's.fair': 'बराबर बाँटें',
  's.measured': 'मापा गया: पिछले 24 घंटे', 's.measured_sub': 'वास्तविक उपयोग ÷ सामान्य उपयोग।', 's.proj': 'अनुमान: अगले 48 घंटे, {p}% आपूर्ति पर', 's.proj_if': 'अगर आपूर्ति {p}% रह जाए? अगले 48 घंटे',
  's.proj_sub': 'वही माँग, दो बार सिम्युलेट की गई। बराबर बँटवारे के बिना लाइन के आख़िरी छोर की इमारतें पहले सूखती हैं।',
  's.unfair': 'पास वाले पहले', 's.fairbar': 'बराबर बँटवारा', 's.worst': 'सबसे कम पानी वाली इमारत: {a} → {b}',
  'loading': 'लोड हो रहा है…',
  't.burst': 'पाइप फट गया', 't.leak': 'छिपा रिसाव', 't.overflow': 'टंकी ओवरफ़्लो', 't.tank_low': 'टंकी कम', 't.night_flow': 'रात में उपयोग',
  't.waste': 'पानी की बर्बादी', 't.sensor_fault': 'सेंसर खराब', 't.tap_left_open': 'नल खुला छूटा',
  'sev.critical': 'अति गंभीर', 'sev.high': 'उच्च', 'sev.medium': 'मध्यम', 'sev.low': 'निम्न', 'sev.info': 'सूचना',
  'B.Hostel A': 'हॉस्टल A', 'B.Hostel B': 'हॉस्टल B', 'B.Canteen': 'कैंटीन', 'B.Academic 1': 'शैक्षणिक भवन 1', 'B.Academic 2': 'शैक्षणिक भवन 2', 'B.Workshop': 'वर्कशॉप',
}

const MR: Partial<Record<Key, string>> = {
  'hud.tag': 'स्मार्ट पाणी डिजिटल ट्विन', 'hud.alerts': 'उघडे इशारे', 'hud.calm': 'सर्व सामान्य', 'hud.lost': 'नुकसान', 'hud.saved': 'स्वयंचलित कृतीने वाचले',
  'nav.dashboard': 'डॅशबोर्ड', 'nav.campus': 'परिसर', 'nav.hardware': 'हार्डवेअर', 'nav.journey': 'डेटाचा प्रवास', 'nav.quality': 'पाणी गुणवत्ता', 'nav.combined': 'एकत्रित सर्किट',
  'tab.overview': 'आढावा', 'tab.patterns': 'वापराचे नमुने', 'tab.forecast': 'अंदाज आणि उपाय', 'tab.supply': 'न्याय्य पुरवठा', 'tab.accuracy': 'ओळखीची अचूकता',
  'tool.report': 'अहवाल', 'tool.projector': 'प्रोजेक्टर मोड', 'tool.lang': 'भाषा',
  'kpi.score': 'पाणी बचत गुण', 'kpi.nrw': 'वाया गेलेले पाणी (NRW)', 'kpi.nrw_sub': '24 तासांत {l} L · मागील तासात {now} L/min', 'kpi.nrw_ex': 'मीटर {s} बिघडला: वगळला',
  'kpi.night': 'रात्रीचा प्रवाह 02–04', 'kpi.night_sub': 'नेहमी {usual} L/min', 'kpi.lost': 'बिघाडामुळे नुकसान', 'kpi.lost_sub': 'स्वयंचलित कृतीने {kl} kL वाचले',
  'kpi.alerts': 'उघडे इशारे', 'kpi.alerts_ok': 'सर्व सामान्य', 'kpi.alerts_sub': '{n} गंभीर',
  'ban.detected': '{t} ला ओळखले', 'ban.same': 'त्याच 5 मिनिटांच्या वाचनात ओळखले', 'ban.after': 'सुरू झाल्यानंतर {n} मिनिटांत ओळखले',
  'ban.onsite': 'जागेवर कृती आवश्यक', 'ban.lost': 'आतापर्यंत नुकसान', 'ban.saved': 'स्वयंचलित कृतीने वाचले', 'ban.more': '+{n} अधिक', 'ban.open': 'तपशील',
  'map.title': 'नेटवर्क आता', 'map.flow': 'पाणी वाहत आहे', 'map.problem': 'समस्या', 'map.closed': 'व्हॉल्व्ह बंद', 'map.dry': 'प्रवाह नाही',
  'map.pump': 'पंप', 'map.on': 'चालू', 'map.off': 'बंद', 'map.trunk': 'मुख्य पाइप', 'map.zone': 'झोन {z}',
  'b.title': 'इमारती', 'b.people': '{n} लोक', 'b.zone': 'झोन {z}', 'b.use': 'वापर', 'b.inlet': 'इनलेट', 'b.pressure': 'दाब', 'b.score': 'गुण', 'b.tank': 'टाकी',
  'st.ok': 'सामान्य', 'st.valve': 'व्हॉल्व्ह {v} बंद', 'st.empty': 'टाकी रिकामी', 'st.low': 'टाकी कमी', 'st.overflow': 'ओसंडून वाहत आहे',
  'st.burst': 'पुरवठा पाइप फुटला', 'st.leak': 'पुरवठ्यात गळती', 'st.night_flow': 'रात्रीचा वापर', 'st.waste': 'नासाडी', 'st.sensor': 'सेन्सर बिघडला', 'st.nopump': 'पंप बंद',
  'h.title': '{name}: पाण्याचा वापर आणि टाकीची पातळी', 'h.use': 'पाण्याचा वापर (L/min)', 'h.tank': 'टाकीची पातळी (%)', 'h.shade': 'छायांकित = इशाऱ्याचा काळ',
  'bal.title': 'पाणी कुठे गेले', 'bal.sub': 'मागील 24 तास, मीटरवरून', 'bal.in': 'पंपातून आले', 'bal.used': 'नळांवर वापर', 'bal.stored': 'टाक्यांमध्ये', 'bal.lost': 'वाया',
  'bal.pipe': 'आता पाइपमधील फरक: {g} L/min', 'bal.month': '≈ {rs}/महिना',
  'p.title': 'वापराचे नमुने', 'p.sub': 'मागील {d} दिवसांचा इतिहास, सरासरी दररोज {kl}', 'p.bar': 'प्रत्येक पट्टी एक दिवस आहे. लहान पट्ट्या आठवड्याच्या शेवटचे दिवस आहेत (कामाच्या दिवशी {wk}, सुट्टीला {we}).',
  'p.building': 'इमारत', 'p.day': 'दररोज', 'p.wkwe': 'कामाचा दिवस / सुट्टी', 'p.peak': 'सर्वोच्च', 'p.lpcd': 'L / व्यक्ती', 'p.night': '02–04 ता.', 'p.trend': 'आठवड्याचा कल',
  'p.profile': 'सरासरी दिवस, तासानुसार (L/min)', 'p.weekend': 'सुट्टी',
  'f.title': '7 दिवसांच्या मागणीचा अंदाज', 'f.campus': 'परिसर', 'f.next': 'पुढील 7 दिवस', 'f.vs': 'मागील आठवड्याच्या तुलनेत', 'f.err': 'तपासलेली त्रुटी', 'f.perday': 'दररोज',
  'f.actual': 'प्रत्यक्ष', 'f.pred': 'अंदाज (एक आठवडा आधी केलेला)', 'f.future': 'अंदाज', 'f.now': 'आता', 'f.req': 'दररोज लागणारे पाणी',
  'f.chart': 'मागील आठवडा (अंदाज विरुद्ध प्रत्यक्ष) आणि पुढील आठवडा',
  'r.title': 'काय करावे', 'r.save': '{rs}/महिना वाचवा',
  'a.title': 'ओळखीची अचूकता', 'a.sub': '{n} यादृच्छिक बिघाड + {c} स्वच्छ चाचण्या', 'a.fault': 'बिघाड', 'a.caught': 'ओळखले', 'a.time': 'ओळखण्याचा वेळ',
  'a.simple': 'साधा डिटेक्टर', 'a.same': 'त्याच वाचनात', 'a.real': 'खरे इशारे', 'a.false': 'खोटे इशारे / दिवस', 'a.ours': 'PureIT',
  's.title': 'न्याय्य पुरवठा', 's.sub': 'पाणी कमी असताना', 's.supply': 'पुरवठा', 's.normal': 'सामान्य (मर्यादा नाही)', 's.pct': 'मागणीच्या {p}%', 's.fair': 'समान वाटा',
  's.measured': 'मोजलेले: मागील 24 तास', 's.measured_sub': 'प्रत्यक्ष वापर ÷ सामान्य वापर.', 's.proj': 'अंदाज: पुढील 48 तास, {p}% पुरवठ्यावर', 's.proj_if': 'पुरवठा {p}% झाला तर? पुढील 48 तास',
  's.proj_sub': 'तीच मागणी, दोनदा सिम्युलेट केली. समान वाटपाशिवाय लाइनच्या शेवटच्या इमारती आधी कोरड्या पडतात.',
  's.unfair': 'जवळचे आधी', 's.fairbar': 'समान वाटप', 's.worst': 'सर्वात कमी पाणी मिळणारी इमारत: {a} → {b}',
  'loading': 'लोड होत आहे…',
  't.burst': 'पाइप फुटला', 't.leak': 'छुपी गळती', 't.overflow': 'टाकी ओसंडली', 't.tank_low': 'टाकी कमी', 't.night_flow': 'रात्रीचा वापर',
  't.waste': 'पाण्याची नासाडी', 't.sensor_fault': 'सेन्सर बिघडला', 't.tap_left_open': 'नळ उघडा राहिला',
  'sev.critical': 'अति गंभीर', 'sev.high': 'उच्च', 'sev.medium': 'मध्यम', 'sev.low': 'कमी', 'sev.info': 'माहिती',
  'B.Hostel A': 'वसतिगृह A', 'B.Hostel B': 'वसतिगृह B', 'B.Canteen': 'कॅन्टीन', 'B.Academic 1': 'शैक्षणिक इमारत 1', 'B.Academic 2': 'शैक्षणिक इमारत 2', 'B.Workshop': 'कार्यशाळा',
}

const DICTS: Record<Lang, Partial<Record<Key, string>>> = { en: EN, hi: HI, mr: MR }
// Keys are checked when written literally; built keys (`tab.${k}`) are accepted and fall back to the key.
export type T = (k: Key | (string & {}), vars?: Record<string, string | number>) => string

export function translate(lang: Lang): T {
  return (k, vars) => {
    let s = DICTS[lang][k as Key] ?? EN[k as Key] ?? k
    if (vars) for (const [n, v] of Object.entries(vars)) s = s.replaceAll(`{${n}}`, String(v))
    return s
  }
}

/** Translator for the current language, plus helpers for names that come from the API. */
export function useT() {
  const { lang, setLang } = useLangState()
  const t = translate(lang)
  const bname = (name: string) => t('B.' + name)
  const ftype = (type: string) => (('t.' + type) in EN ? t('t.' + type) : type.replace(/_/g, ' '))
  return { t, lang, setLang, bname, ftype }
}
