'use strict';
'require view';
'require dom';
'require rpc';
'require poll';
'require ui';
'require uci';

var callChrony = rpc.declare({ object: 'luci.rtc', method: 'chrony', params: ['history'], expect: {} });
var callClientLookup = rpc.declare({ object: 'luci.rtc', method: 'chrony_client_lookup', params: ['query'], expect: {} });
var callChronyAction = rpc.declare({ object: 'luci.rtc', method: 'chrony_action', params: ['action'], expect: {} });

function loadStylesheet() {
	if (document.getElementById('rtc-view-css'))
		return;
	var ver = (L.env && L.env.resource_version) ? ('?v=' + L.env.resource_version) : '';
	var head = document.querySelector('head');
	if (!head)
		return;
	head.appendChild(E('link', {
		id: 'rtc-view-css',
		rel: 'stylesheet',
		type: 'text/css',
		href: L.resource('view/status/rtc/rtc.css') + ver
	}));
}

function prop(obj, key, def) {
	return (obj && obj[key] != null) ? obj[key] : def;
}

function at(arr, idx, def) {
	return (Array.isArray(arr) && arr[idx] != null) ? arr[idx] : def;
}

function fmtNum(v, dec, unit) {
	if (v == null || isNaN(v))
		return '—';
	var s = (dec != null) ? Number(v).toFixed(dec) : String(v);
	return unit ? (s + ' ' + unit) : s;
}

function fmtSecSmart(sec, signed) {
	if (sec == null || isNaN(sec))
		return '—';
	var n = Number(sec), abs = Math.abs(n);
	var pfx = (signed && n > 0) ? '+' : '';
	if (abs < 0.000001 && abs > 0)
		return pfx + (n * 1e9).toFixed(0) + ' ns';
	if (abs < 0.001)
		return pfx + (n * 1e6).toFixed(1) + ' µs';
	if (abs < 1)
		return pfx + (n * 1e3).toFixed(2) + ' ms';
	return pfx + n.toFixed(3) + ' s';
}

function fmtAge(s) {
	if (s == null || isNaN(s))
		return '—';
	var n = Math.floor(Number(s));
	if (n < 60) return n + 's';
	if (n < 3600) return Math.floor(n / 60) + 'm ' + (n % 60) + 's';
	return Math.floor(n / 3600) + 'h ' + Math.floor((n % 3600) / 60) + 'm';
}

function fmtUtc(sec) {
	if (!sec || sec < 1700000000)
		return '—';
	return new Date(sec * 1000).toISOString().replace('T', ' ').replace('.000Z', ' UTC');
}

function pill(text, tone) {
	return E('span', { class: 'rtc-pill rtc-pill-' + (tone || 'mut') }, text);
}

function flagPill(cond, onTxt, offTxt, onTone, offTone) {
	return pill(cond ? onTxt : offTxt, cond ? onTone : offTone);
}

function widgetBox(title, rightNode, bodyNode, flush) {
	var headKids = [E('h3', { class: 'rtc-box-title' }, title)];
	if (rightNode)
		headKids.push(rightNode);
	return E('div', { class: 'rtc-box' }, [
		E('div', { class: 'rtc-box-head' }, headKids),
		E('div', { class: flush ? 'rtc-box-body-flush' : 'rtc-box-body' }, bodyNode)
	]);
}

function kvRows(rows) {
	return E('table', { class: 'rtc-kv' }, rows.map(function(r) {
		return E('tr', {}, [E('td', { class: 'rtc-k' }, r[0]), E('td', { class: 'rtc-v' }, r[1])]);
	}));
}

function kpiPair(l1, v1, l2, v2) {
	return E('div', { class: 'rtc-kpi-pair' }, [
		E('div', {}, [E('div', { class: 'rtc-kpi-item-lbl' }, l1), E('div', { class: 'rtc-kpi-item-val' }, v1)]),
		E('div', {}, [E('div', { class: 'rtc-kpi-item-lbl' }, l2), E('div', { class: 'rtc-kpi-item-val' }, v2)])
	]);
}

function svgEl(tag, attrs) {
	var el = document.createElementNS('http://www.w3.org/2000/svg', tag);
	Object.keys(attrs || {}).forEach(function(k) { el.setAttribute(k, String(attrs[k])); });
	return el;
}

function computeRange(pts, lo, hi) {
	var min = (lo != null) ? lo : Math.min.apply(null, pts);
	var max = (hi != null) ? hi : Math.max.apply(null, pts);
	if (max - min < 0.0001) {
		max += 1;
		min -= 1;
	}
	return { min: min, max: max };
}

function buildAreaSvg(pts, w, h, color, lo, hi, gridLines) {
	var r = computeRange(pts, lo, hi);
	var pad = 4, step = w / (pts.length - 1);
	var coords = pts.map(function(v, i) {
		var x = (i * step).toFixed(1);
		var y = (h - pad - ((v - r.min) / (r.max - r.min)) * (h - pad * 2)).toFixed(1);
		return x + ',' + y;
	});
	var svg = svgEl('svg', { viewBox: '0 0 ' + w + ' ' + h, class: gridLines ? 'rtc-chart-svg' : 'rtc-spark-svg', preserveAspectRatio: 'none' });
	if (gridLines) {
		[0.25, 0.5, 0.75].forEach(function(f) {
			var gy = (h * f).toFixed(1);
			svg.appendChild(svgEl('line', { x1: 0, y1: gy, x2: w, y2: gy, stroke: 'rgba(128,128,128,0.2)', 'stroke-width': 1 }));
		});
	}
	svg.appendChild(svgEl('polygon', { points: '0,' + h + ' ' + coords.join(' ') + ' ' + w + ',' + h, fill: color, 'fill-opacity': '0.16' }));
	svg.appendChild(svgEl('polyline', { points: coords.join(' '), fill: 'none', stroke: color, 'stroke-width': gridLines ? '2' : '1.8', 'vector-effect': 'non-scaling-stroke' }));
	return { svg: svg, min: r.min, max: r.max };
}

function sparkWidget(values, color) {
	var pts = values.filter(function(v) { return v != null && !isNaN(v); });
	if (pts.length < 2)
		return E('div', { class: 'rtc-spark-wrap' }, [E('div', { class: 'rtc-spark-empty' }, 'Collecting samples...')]);
	return E('div', { class: 'rtc-spark-wrap' }, [buildAreaSvg(pts, 240, 38, color, null, null, false).svg]);
}

function seriesScale(hist, idx, mult) {
	return (hist || []).map(function(row) {
		var v = at(row, idx, null);
		return (v == null || isNaN(v)) ? null : (Number(v) * mult);
	});
}

function statePill(mode, st) {
	var tag = (mode || '^') + (st || '?');
	if (st === '*') return pill(tag + ' Selected', 'ok');
	if (st === '+') return pill(tag + ' Combined', 'info');
	if (st === '-') return pill(tag + ' Unused', 'mut');
	if (st === 'x') return pill(tag + ' Falseticker', 'err');
	return pill(tag + ' Unusable', 'warn');
}

function reachVisual(octStr) {
	var val = parseInt(String(octStr || '0'), 8) || 0;
	var bits = [];
	for (var i = 7; i >= 0; i--)
		bits.push(E('span', { class: 'rtc-reach-bit' + (((val >> i) & 1) ? ' on' : '') }));
	return E('span', { class: 'rtc-mono' }, [
		String(octStr || '0'),
		E('span', { class: 'rtc-reach-bar', title: '8-poll reachability shift register' }, bits)
	]);
}

function heroTags(ch) {
	var tr = prop(ch, 'tracking', {});
	var leapOk = prop(tr, 'leap', '') === 'Normal';
	return E('div', { class: 'rtc-hero-tags' }, [
		flagPill(!!prop(ch, 'ok', false), 'Chrony Active', 'Chrony Offline', 'ok', 'err'),
		pill('Stratum ' + prop(tr, 'stratum', '—'), prop(tr, 'stratum', 9) <= 2 ? 'ok' : 'info'),
		pill(prop(ch, 'nts_active', 0) + ' NTS Peers', prop(ch, 'nts_active', 0) > 0 ? 'info' : 'mut'),
		flagPill(!!prop(ch, 'nts_server', false), 'NTS Server ON', 'NTP Only', 'ok', 'mut'),
		flagPill(leapOk, 'Leap Normal', prop(tr, 'leap', 'Unsync'), 'ok', 'warn')
	]);
}

function renderHero(ch, actionsNode, refreshLabel) {
	var tr = prop(ch, 'tracking', {}), act = prop(ch, 'activity', {});
	var ref = prop(tr, 'ref_name', 'No Reference') + ' (' + prop(tr, 'ref_id', '—') + ')';
	var sub = 'Ref ' + ref + '  •  ' + prop(act, 'online', 0) + ' online / ' + prop(act, 'offline', 0) + ' offline' +
		'  •  PPS SQW ' + (prop(ch, 'pps_refclock', false) ? 'Attached' : 'Off') +
		'  •  ' + refreshLabel;

	return E('div', { class: 'rtc-box' }, [
		E('div', { class: 'rtc-hero' }, [
			E('div', { class: 'rtc-hero-id' }, [
				E('span', { class: 'rtc-dot' + (prop(ch, 'ok', false) ? ' online' : '') }),
				E('div', {}, [
					E('div', { class: 'rtc-hero-title' }, 'Chrony NTP / NTS Discipline  —  ' + fmtSecSmart(prop(tr, 'sys_offset_s', null), true)),
					E('div', { class: 'rtc-hero-meta' }, sub)
				])
			]),
			heroTags(ch),
			actionsNode
		])
	]);
}

function renderKpiCards(ch, hist) {
	var tr = prop(ch, 'tracking', {}), act = prop(ch, 'activity', {}), ss = prop(ch, 'serverstats', {});
	var srcs = prop(ch, 'sources', []) || [];
	var combined = srcs.filter(function(s) { return s.state === '*' || s.state === '+'; }).length;
	var clients = (prop(ch, 'clients', []) || []).filter(function(c) { return prop(c, 'ntp_pkts', 0) > 0; });

	var offCard = widgetBox('System Clock Offset', pill(prop(tr, 'leap', '—'), prop(tr, 'leap', '') === 'Normal' ? 'ok' : 'warn'),
		E('div', { class: 'rtc-kpi-body' }, [
			kpiPair('Current Offset', fmtSecSmart(prop(tr, 'sys_offset_s', null), true), 'RMS Offset', fmtSecSmart(prop(tr, 'rms_offset_s', null), false)),
			E('div', { class: 'rtc-kpi-foot' }, [
				E('span', {}, 'Last: ' + fmtSecSmart(prop(tr, 'last_offset_s', null), true)),
				E('span', {}, 'Root Delay: ' + fmtSecSmart(prop(tr, 'root_delay_s', null), false))
			]),
			sparkWidget(seriesScale(hist, 1, 1e6), '#4da1c0')
		]), true);

	var freqCard = widgetBox('Oscillator Frequency & Skew', pill('S' + prop(tr, 'stratum', '?'), 'info'),
		E('div', { class: 'rtc-kpi-body' }, [
			kpiPair('Frequency', fmtNum(prop(tr, 'freq_ppm', null), 3, 'ppm'), 'Skew Bound', fmtNum(prop(tr, 'skew_ppm', null), 3, 'ppm')),
			E('div', { class: 'rtc-kpi-foot' }, [
				E('span', {}, 'Residual: ' + fmtNum(prop(tr, 'resid_freq_ppm', null), 3, 'ppm')),
				E('span', {}, 'Root Disp: ' + fmtSecSmart(prop(tr, 'root_disp_s', null), false))
			]),
			sparkWidget(seriesScale(hist, 2, 1), '#e0a800')
		]), true);

	var srcCard = widgetBox('Consensus & NTS Peers', pill(combined + ' combined', combined >= 3 ? 'ok' : 'warn'),
		E('div', { class: 'rtc-kpi-body' }, [
			kpiPair('Online Sources', String(prop(act, 'online', 0)), 'NTS Authenticated', String(prop(ch, 'nts_active', 0))),
			E('div', { class: 'rtc-kpi-foot' }, [
				E('span', {}, 'Total Configured: ' + srcs.length),
				E('span', {}, 'Update Iv: ' + fmtNum(prop(tr, 'update_iv_s', null), 1, 's'))
			]),
			sparkWidget(seriesScale(hist, 3, 1e3), '#8e5bd8')
		]), true);

	var srvCard = widgetBox('LAN Server & Clients', pill(clients.length + ' LAN hosts', 'ok'),
		E('div', { class: 'rtc-kpi-body' }, [
			kpiPair('NTP Served', String(prop(ss, 'ntp_rx', 0)), 'NTS-KE Handshakes', String(prop(ss, 'ntske_acc', 0))),
			E('div', { class: 'rtc-kpi-foot' }, [
				E('span', {}, 'Auth NTP: ' + prop(ss, 'ntp_auth', 0) + ' • Drops: ' + prop(ss, 'ntp_drop', 0)),
				E('span', {}, 'Kernel RX TS: ' + prop(ss, 'rx_kernel_ts', 0))
			]),
			sparkWidget(seriesScale(hist, 4, 1e3), '#00ac59')
		]), true);

	return E('div', { class: 'rtc-kpi-grid' }, [offCard, freqCard, srcCard, srvCard]);
}

function renderTrackingPane(ch) {
	var tr = prop(ch, 'tracking', {}), act = prop(ch, 'activity', {}), ss = prop(ch, 'serverstats', {});

	var trackBox = widgetBox('Chrony Tracking State (chronyc tracking)', pill(prop(tr, 'ref_id', '—'), 'info'), kvRows([
		['Reference Source', prop(tr, 'ref_name', '—') + '  (' + prop(tr, 'ref_id', '—') + ')'],
		['Stratum & Leap', 'Stratum ' + prop(tr, 'stratum', '—') + '  •  Leap ' + prop(tr, 'leap', '—')],
		['Reference Time (UTC)', fmtUtc(prop(tr, 'ref_time', 0))],
		['System / Last / RMS Offset', fmtSecSmart(prop(tr, 'sys_offset_s', null), true) + '  •  Last ' +
			fmtSecSmart(prop(tr, 'last_offset_s', null), true) + '  •  RMS ' + fmtSecSmart(prop(tr, 'rms_offset_s', null), false)],
		['Frequency / Residual / Skew', fmtNum(prop(tr, 'freq_ppm', null), 3, 'ppm') + '  •  Resid ' +
			fmtNum(prop(tr, 'resid_freq_ppm', null), 3, 'ppm') + '  •  Skew ±' + fmtNum(prop(tr, 'skew_ppm', null), 3, 'ppm')],
		['Root Delay / Dispersion', fmtSecSmart(prop(tr, 'root_delay_s', null), false) + '  /  ' + fmtSecSmart(prop(tr, 'root_disp_s', null), false)],
		['Update Interval & Activity', fmtNum(prop(tr, 'update_iv_s', null), 1, 's') + '  •  Online ' + prop(act, 'online', 0) +
			', Offline ' + prop(act, 'offline', 0) + ', Burst ' + prop(act, 'burst_online', 0) + ', Unresolved ' + prop(act, 'unresolved', 0)]
	]), true);

	var srvBox = widgetBox('NTP / NTS Server Statistics (chronyc serverstats)', flagPill(!!prop(ch, 'nts_server', false), 'NTS-KE Active', 'NTP Server', 'ok', 'info'), kvRows([
		['NTP Packets RX / Dropped', prop(ss, 'ntp_rx', 0) + '  /  ' + prop(ss, 'ntp_drop', 0)],
		['Authenticated / Interleaved NTP', prop(ss, 'ntp_auth', 0) + '  /  ' + prop(ss, 'ntp_xleave', 0)],
		['NTS-KE Accepted / Dropped', prop(ss, 'ntske_acc', 0) + '  /  ' + prop(ss, 'ntske_drop', 0)],
		['Command Packets RX / Dropped', prop(ss, 'cmd_rx', 0) + '  /  ' + prop(ss, 'cmd_drop', 0)],
		['Client Log Drops / TS Held', prop(ss, 'log_drop', 0) + '  /  ' + prop(ss, 'ts_held', 0) + ' (span ' + prop(ss, 'ts_span', 0) + ' s)'],
		['RX Timestamps (Kernel / Daemon / HW)', prop(ss, 'rx_kernel_ts', 0) + '  /  ' + prop(ss, 'rx_daemon_ts', 0) + '  /  ' + prop(ss, 'rx_hw_ts', 0)],
		['TX Timestamps (Kernel / Daemon / HW)', prop(ss, 'tx_kernel_ts', 0) + '  /  ' + prop(ss, 'tx_daemon_ts', 0) + '  /  ' + prop(ss, 'tx_hw_ts', 0)]
	]), true);

	return E('div', { class: 'rtc-grid-2' }, [trackBox, srvBox]);
}

function fmtAuthCell(au) {
	if (!au || au.mode === '-')
		return pill('Plain', 'mut');
	return E('span', {}, [
		pill(au.mode, 'info'),
		' ' + prop(au, 'klen', 0) + 'b • ' + prop(au, 'cookies', 0) + 'c'
	]);
}

function renderSourceRow(s) {
	var st = prop(s, 'stats', {}), se = prop(s, 'sel', {});
	var freqSkew = (st && st.freq_ppm != null) ? (fmtNum(st.freq_ppm, 2, '') + ' ± ' + fmtNum(st.skew_ppm, 1, 'ppm')) : '—';
	var selTxt = se ? (prop(se, 'sel_state', '—') + ' • ' + fmtNum(se.score, 1, '')) : '—';
	var samples = st ? (prop(st, 'np', 0) + '/' + prop(st, 'nr', 0) + ' (' + fmtAge(st.span) + ')') : '—';

	return E('tr', {}, [
		E('td', {}, statePill(s.mode, s.state)),
		E('td', { class: 'rtc-mono' }, prop(s, 'name', '—')),
		E('td', {}, 'S' + prop(s, 'stratum', '—')),
		E('td', {}, '2^' + prop(s, 'poll', 0) + ' (' + Math.pow(2, prop(s, 'poll', 0)) + 's)'),
		E('td', {}, reachVisual(s.reach)),
		E('td', {}, fmtAge(s.last_rx)),
		E('td', {}, fmtSecSmart(s.adj_offset_s, true) + ' ± ' + fmtSecSmart(s.err_s, false)),
		E('td', {}, st ? fmtSecSmart(st.std_dev_s, false) : '—'),
		E('td', {}, freqSkew),
		E('td', {}, samples),
		E('td', {}, fmtAuthCell(s.auth)),
		E('td', {}, selTxt)
	]);
}

function renderSourcesPane(ch, filterText) {
	var q = String(filterText || '').trim().toLowerCase();
	var all = prop(ch, 'sources', []) || [];
	var list = q ? all.filter(function(s) {
		var auth = (s.auth && s.auth.mode) ? s.auth.mode : 'plain';
		return (String(s.name || '') + ' ' + String(s.state || '') + ' ' + auth).toLowerCase().indexOf(q) >= 0;
	}) : all;

	var rows = list.length ? list.map(renderSourceRow) : [
		E('tr', {}, [E('td', { colspan: 12 }, 'No Chrony sources match "' + q + '".')])
	];
	var tbl = E('div', { class: 'rtc-scroll-x' }, [
		E('table', { class: 'rtc-reg-grid' }, [
			E('tr', {}, [
				E('th', {}, 'State'), E('th', {}, 'Source'), E('th', {}, 'Stratum'),
				E('th', {}, 'Poll'), E('th', {}, 'Reach'), E('th', {}, 'LastRx'),
				E('th', {}, 'Offset ± Err'), E('th', {}, 'StdDev'), E('th', {}, 'Freq ± Skew'),
				E('th', {}, 'NP/NR (Span)'), E('th', {}, 'Auth / NTS'), E('th', {}, 'Select')
			])
		].concat(rows))
	]);
	return widgetBox('Chrony Sources, Sourcestats, Authdata & Selectdata', pill(list.length + ' / ' + all.length + ' sources', 'info'), tbl, true);
}

function renderNtpDataRow(n) {
	return E('tr', {}, [
		E('td', { class: 'rtc-mono' }, prop(n, 'remote', '—')),
		E('td', {}, 'S' + prop(n, 'stratum', '—') + ' (' + prop(n, 'ref_id', '—') + ')'),
		E('td', {}, fmtSecSmart(n.offset_s, true)),
		E('td', {}, fmtSecSmart(n.peer_delay_s, false)),
		E('td', {}, fmtSecSmart(n.peer_disp_s, false)),
		E('td', {}, fmtSecSmart(n.resp_time_s, false)),
		E('td', {}, flagPill(n.auth, 'NTS', 'Plain', 'info', 'mut')),
		E('td', {}, (n.interleaved ? 'Xleave • ' : '') + prop(n, 'tx_ts', '—') + '/' + prop(n, 'rx_ts', '—')),
		E('td', { class: 'rtc-mono' }, prop(n, 'tests', '—')),
		E('td', {}, prop(n, 'good_rx', 0) + '/' + prop(n, 'total_rx', 0) + ' (TX ' + prop(n, 'total_tx', 0) + ')')
	]);
}

function renderNtpDataPane(ch) {
	var list = prop(ch, 'ntpdata', []) || [];
	var rows = list.length ? list.map(renderNtpDataRow) : [
		E('tr', {}, [E('td', { colspan: 10 }, 'No peer ntpdata available.')])
	];
	var tbl = E('div', { class: 'rtc-scroll-x' }, [
		E('table', { class: 'rtc-reg-grid' }, [
			E('tr', {}, [
				E('th', {}, 'Remote Peer'), E('th', {}, 'Stratum / RefID'), E('th', {}, 'Offset'),
				E('th', {}, 'Peer RTT'), E('th', {}, 'Dispersion'), E('th', {}, 'Resp Time'),
				E('th', {}, 'Auth'), E('th', {}, 'TS (TX/RX)'), E('th', {}, 'NTP Tests'), E('th', {}, 'Good/RX (TX)')
			])
		].concat(rows))
	]);
	return widgetBox('Per-Peer NTP Measurement Diagnostics (chronyc ntpdata)', pill(list.length + ' peers', 'mut'), tbl, true);
}

function renderClientRow(c) {
	var host = prop(c, 'host', '') || '—';
	var mac = prop(c, 'mac', '') || '—';
	var iface = prop(c, 'iface', '') || '—';
	var iv = (c.ntp_iv != null) ? ('2^' + c.ntp_iv + ' (' + Math.pow(2, c.ntp_iv) + 's)') : '—';
	return E('tr', {}, [
		E('td', {}, host !== '—' ? E('strong', {}, host) : '—'),
		E('td', { class: 'rtc-mono' }, prop(c, 'ip', '—')),
		E('td', { class: 'rtc-mono' }, mac),
		E('td', {}, pill(iface, iface === 'br-lan' ? 'info' : 'mut')),
		E('td', {}, String(prop(c, 'ntp_pkts', 0))),
		E('td', {}, pill(String(prop(c, 'ntp_drop', 0)), prop(c, 'ntp_drop', 0) > 0 ? 'warn' : 'ok')),
		E('td', {}, iv),
		E('td', {}, fmtAge(c.ntp_last_s)),
		E('td', {}, prop(c, 'cmd_pkts', 0) + ' / ' + prop(c, 'cmd_drop', 0))
	]);
}

function renderClientsTable(clients, query) {
	var list = clients || [];
	var rows = list.length ? list.map(renderClientRow) : [
		E('tr', {}, [E('td', { colspan: 9 }, query ? ('No connected clients matching "' + query + '".') : 'No clients recorded yet.')])
	];
	return E('div', { class: 'rtc-scroll-x' }, [
		E('table', { class: 'rtc-reg-grid' }, [
			E('tr', {}, [
				E('th', {}, 'Hostname'), E('th', {}, 'IP Address'), E('th', {}, 'MAC Address'),
				E('th', {}, 'Interface'), E('th', {}, 'NTP Pkts'), E('th', {}, 'Drops'),
				E('th', {}, 'Avg Interval'), E('th', {}, 'Last NTP'), E('th', {}, 'Cmd / Drop')
			])
		].concat(rows))
	]);
}

function renderLargeChartBox(title, unit, dec, values, color) {
	var pts = values.filter(function(v) { return v != null && !isNaN(v); });
	if (pts.length < 2)
		return widgetBox(title, pill('Waiting', 'mut'), E('div', { class: 'rtc-spark-empty' }, 'Collecting samples...'), false);
	var built = buildAreaSvg(pts, 460, 150, color, null, null, true);
	var avg = pts.reduce(function(a, b) { return a + b; }, 0) / pts.length;
	var cur = pts[pts.length - 1];
	var mn = Math.min.apply(null, pts), mx = Math.max.apply(null, pts);
	var mid = (built.min + built.max) / 2;

	return widgetBox(title, pill(fmtNum(cur, dec, unit), 'info'), E('div', {}, [
		E('div', { class: 'rtc-chart-wrap' }, [
			E('div', { class: 'rtc-chart-axis' }, [
				E('span', {}, fmtNum(built.max, dec, '')),
				E('span', {}, fmtNum(mid, dec, '')),
				E('span', {}, fmtNum(built.min, dec, ''))
			]),
			E('div', { class: 'rtc-chart-canvas' }, [built.svg])
		]),
		E('div', { class: 'rtc-chart-stats' }, [
			E('span', {}, ['Min: ', E('strong', {}, fmtNum(mn, dec, unit))]),
			E('span', {}, ['Avg: ', E('strong', {}, fmtNum(avg, dec, unit))]),
			E('span', {}, ['Max: ', E('strong', {}, fmtNum(mx, dec, unit))]),
			E('span', {}, ['Points: ', E('strong', {}, String(pts.length))])
		])
	]), false);
}

function renderChartsGrid(hist) {
	return E('div', { class: 'rtc-grid-2' }, [
		renderLargeChartBox('System Clock Offset (Chrony)', 'µs', 1, seriesScale(hist, 1, 1e6), '#4da1c0'),
		renderLargeChartBox('Clock Frequency Drift', 'ppm', 3, seriesScale(hist, 2, 1), '#e0a800'),
		renderLargeChartBox('Root Delay to Stratum 1', 'ms', 2, seriesScale(hist, 3, 1e3), '#8e5bd8'),
		renderLargeChartBox('Root Dispersion Bound', 'ms', 2, seriesScale(hist, 4, 1e3), '#00ac59')
	]);
}

function ctrlRow(title, desc, buttons) {
	return E('div', { class: 'rtc-ctrl-row' }, [
		E('div', { class: 'rtc-ctrl-info' }, [
			E('div', { class: 'rtc-ctrl-title' }, title),
			E('div', { class: 'rtc-ctrl-desc' }, desc)
		]),
		E('div', { class: 'rtc-ctrl-btns' }, buttons)
	]);
}

function makeBtn(label, cls, fn) {
	return E('button', { class: 'btn ' + (cls || 'cbi-button-action'), click: fn }, label);
}

return view.extend({
	hist: [],
	activeTab: 'tracking',
	srcFilter: '',
	clientQuery: '',
	clientOverride: null,
	refreshLabel: 'Refresh (LuCI)',

	load: function() {
		loadStylesheet();
		return Promise.all([callChrony(true), L.resolveDefault(uci.load('rtc'), null)]);
	},

	runAction: function(act, toastEl, refreshCb) {
		toastEl.textContent = 'Running chronyc ' + act + '...';
		return callChronyAction(act).then(function(res) {
			toastEl.textContent = (res && res.ok ? 'OK: ' : 'Error: ') + prop(res, 'msg', 'done');
			if (refreshCb)
				refreshCb();
		}).catch(function(e) {
			toastEl.textContent = 'RPC error: ' + e.message;
		});
	},

	confirmMakestep: function(toastEl, refreshCb) {
		var self = this;
		ui.showModal('Force Chrony Makestep', [
			E('p', {}, 'Immediately step the router system clock to cancel any remaining slew offset? Use only if offset is large.'),
			E('div', { class: 'right' }, [
				E('button', { class: 'btn', click: ui.hideModal }, 'Cancel'),
				' ',
				E('button', {
					class: 'btn cbi-button-negative important',
					click: function() { ui.hideModal(); self.runAction('makestep', toastEl, refreshCb); }
				}, 'Step Clock Now')
			])
		]);
	},

	exportJson: function(getData, toastEl) {
		var blob = new Blob([JSON.stringify(getData() || {}, null, 2)], { type: 'application/json' });
		var url = URL.createObjectURL(blob);
		var a = document.createElement('a');
		a.href = url;
		a.download = 'chrony-snapshot-' + Date.now() + '.json';
		a.click();
		URL.revokeObjectURL(url);
		toastEl.textContent = 'Exported Chrony JSON snapshot.';
	},

	buildHeroActions: function(getData, toastEl, refreshCb) {
		var self = this;
		return E('div', { class: 'rtc-hero-actions' }, [
			makeBtn('Burst 4/4', 'cbi-button-apply', function() { self.runAction('burst', toastEl, refreshCb); }),
			makeBtn('Refresh DNS', 'cbi-button-action', function() { self.runAction('refresh', toastEl, refreshCb); }),
			makeBtn('Export JSON', 'cbi-button-positive', function() { self.exportJson(getData, toastEl); }),
			toastEl
		]);
	},

	buildControlsPane: function(toastEl, refreshCb) {
		var self = this;
		var pollBox = widgetBox('Upstream Polling & Sources', pill('chronyc', 'info'), E('div', { class: 'rtc-ctrl-list' }, [
			ctrlRow('Burst Poll All Online Sources', 'Send 4 rapid measurements (burst 4/4) to sharpen offset and skew immediately.', [
				makeBtn('Burst 4/4', 'cbi-button-apply', function() { self.runAction('burst', toastEl, refreshCb); })
			]),
			ctrlRow('Refresh DNS & Reload Sources', 'Re-resolve server hostnames or reload /var/etc/chrony.d/*.sources.', [
				makeBtn('Refresh DNS', 'cbi-button-neutral', function() { self.runAction('refresh', toastEl, refreshCb); }),
				makeBtn('Reload Sources', 'cbi-button-neutral', function() { self.runAction('reload_sources', toastEl, refreshCb); }),
				makeBtn('Reset Sources', 'cbi-button-neutral', function() { self.runAction('reset_sources', toastEl, refreshCb); })
			]),
			ctrlRow('Link State Override', 'Mark all sources online/offline manually if WAN link changed.', [
				makeBtn('Set Online', 'cbi-button-positive', function() { self.runAction('online', toastEl, refreshCb); }),
				makeBtn('Set Offline', 'cbi-button-neutral', function() { self.runAction('offline', toastEl, refreshCb); })
			])
		]), false);

		var maintBox = widgetBox('Logs, Dump & Clock Step', pill('Maintenance', 'mut'), E('div', { class: 'rtc-ctrl-list' }, [
			ctrlRow('Cycle RAM Logs & Dump Measurements', 'Reopen /var/log/chrony/*.log or persist current measurements.', [
				makeBtn('Cycle Logs', 'cbi-button-neutral', function() { self.runAction('cyclelogs', toastEl, refreshCb); }),
				makeBtn('Dump Stats', 'cbi-button-neutral', function() { self.runAction('dump', toastEl, refreshCb); })
			]),
			ctrlRow('Reset Client Counters', 'Zero out accumulated per-client packet counters (chronyc clients -r).', [
				makeBtn('Reset Clients', 'cbi-button-neutral', function() { self.runAction('clients_reset', toastEl, refreshCb); })
			]),
			E('div', { class: 'rtc-danger-zone' }, [
				E('div', { class: 'rtc-danger-head' }, 'Immediate Clock Step — Requires Confirmation'),
				E('div', { class: 'rtc-ctrl-btns' }, [
					makeBtn('Makestep Clock', 'cbi-button-negative', function() { self.confirmMakestep(toastEl, refreshCb); })
				])
			])
		]), false);

		return E('div', { class: 'rtc-grid-2' }, [pollBox, maintBox]);
	},

	buildTabs: function(panes) {
		var self = this;
		var defs = [
			['tracking', 'Tracking & Server'],
			['sources', 'Sources & NTS'],
			['ntpdata', 'NTP Peer Data'],
			['clients', 'Connected Clients'],
			['charts', 'Live Charts'],
			['controls', 'Controls']
		];
		var tabEls = {};

		function selectTab(id) {
			self.activeTab = id;
			defs.forEach(function(d) {
				var active = (d[0] === id);
				tabEls[d[0]].className = active ? 'cbi-tab' : 'cbi-tab-disabled';
				panes[d[0]].style.display = active ? '' : 'none';
			});
		}

		var ul = E('ul', { class: 'cbi-tabmenu rtc-tabs' }, defs.map(function(d) {
			var li = E('li', { class: d[0] === self.activeTab ? 'cbi-tab' : 'cbi-tab-disabled' }, [
				E('a', { href: '#', click: function(ev) { ev.preventDefault(); selectTab(d[0]); } }, d[1])
			]);
			tabEls[d[0]] = li;
			return li;
		}));
		selectTab(self.activeTab);
		return ul;
	},

	appendLiveSample: function(ch) {
		var tr = prop(ch, 'tracking', null);
		if (!tr || tr.sys_offset_s == null)
			return;
		var stamp = new Date().toISOString();
		this.hist.push([stamp, tr.sys_offset_s, tr.freq_ppm, tr.root_delay_s, tr.root_disp_s, tr.stratum]);
		if (this.hist.length > 240)
			this.hist.shift();
	},

	filterClientsLocal: function(clients) {
		var q = String(this.clientQuery || '').trim().toLowerCase();
		if (!q)
			return clients || [];
		return (clients || []).filter(function(c) {
			var hay = (prop(c, 'ip', '') + ' ' + prop(c, 'host', '') + ' ' + prop(c, 'mac', '') + ' ' + prop(c, 'iface', '')).toLowerCase();
			return hay.indexOf(q) >= 0;
		});
	},

	updateLive: function(slots, ch) {
		var data = ch || {};
		this.appendLiveSample(data);
		dom.content(slots.hero, renderHero(data, slots.heroActions, this.refreshLabel));
		dom.content(slots.kpis, renderKpiCards(data, this.hist));
		dom.content(slots.tracking, renderTrackingPane(data));
		dom.content(slots.sourcesTbl, renderSourcesPane(data, this.srcFilter));
		dom.content(slots.ntpdata, renderNtpDataPane(data));
		var clList = this.clientOverride ? this.clientOverride : this.filterClientsLocal(prop(data, 'clients', []));
		dom.content(slots.clientsTbl, renderClientsTable(clList, this.clientQuery));
		slots.clientsBadge.textContent = clList.length + ' / ' + (prop(data, 'clients', []) || []).length + ' clients';
		dom.content(slots.charts, renderChartsGrid(this.hist));
	},

	registerPoll: function(onData) {
		var customS = Number((uci.get && uci.get('rtc', 'main', 'ui_refresh_s')) || 0);
		var luciIv = (L.env && L.env.pollinterval) ? L.env.pollinterval : 5;
		var fn = function() { return callChrony(false).then(function(ch) { onData(ch || {}); }); };
		if (customS >= 1 && customS <= 60) {
			this.refreshLabel = 'Refresh ' + customS + 's (Custom)';
			poll.add(fn, customS);
		} else {
			this.refreshLabel = 'Refresh ' + luciIv + 's (LuCI)';
			poll.add(fn);
		}
	},

	buildFilterBar: function(placeholder, onChange, extraBtns) {
		var inp = E('input', { type: 'text', class: 'rtc-search-input', placeholder: placeholder });
		inp.addEventListener('input', function() { onChange(inp.value); });
		return {
			input: inp,
			node: E('div', { class: 'rtc-filter-bar' }, [inp].concat(extraBtns || []))
		};
	},

	render: function(res) {
		var self = this;
		var cur = res[0] || {};
		this.hist = Array.isArray(cur.history) ? cur.history.slice() : [];

		var toastEl = E('span', { class: 'rtc-toast' }, '');
		var heroSlot = E('div', {}), kpiSlot = E('div', {}), trackPane = E('div', {});
		var srcTblSlot = E('div', {}), ntpPane = E('div', {}), chartsPane = E('div', {});
		var clientsTblSlot = E('div', {}), clientsBadge = pill('0 clients', 'info');

		var slots = {
			hero: heroSlot, heroActions: null, kpis: kpiSlot, tracking: trackPane,
			sourcesTbl: srcTblSlot, ntpdata: ntpPane, clientsTbl: clientsTblSlot,
			clientsBadge: clientsBadge, charts: chartsPane
		};
		var refreshNow = function() {
			return callChrony(false).then(function(ch) { cur = ch || {}; self.clientOverride = null; self.updateLive(slots, cur); });
		};
		slots.heroActions = this.buildHeroActions(function() { return cur; }, toastEl, refreshNow);

		var srcBar = this.buildFilterBar('Filter source, state (*, +, -), or NTS...', function(v) {
			self.srcFilter = v;
			dom.content(srcTblSlot, renderSourcesPane(cur, self.srcFilter));
		}, []);
		var sourcesPane = E('div', { class: 'rtc-root' }, [
			widgetBox('Filter Sources', null, srcBar.node, false),
			srcTblSlot
		]);

		var runLookup = function() {
			return callClientLookup(self.clientQuery).then(function(r) {
				self.clientOverride = prop(r, 'clients', []);
				dom.content(clientsTblSlot, renderClientsTable(self.clientOverride, self.clientQuery));
				clientsBadge.textContent = self.clientOverride.length + ' / ' + prop(r, 'total', 0) + ' matched';
			});
		};
		var cliBar = this.buildFilterBar('Lookup client by hostname, IP, MAC, or iface...', function(v) {
			self.clientQuery = v;
			self.clientOverride = null;
			var filtered = self.filterClientsLocal(prop(cur, 'clients', []));
			dom.content(clientsTblSlot, renderClientsTable(filtered, self.clientQuery));
			clientsBadge.textContent = filtered.length + ' / ' + (prop(cur, 'clients', []) || []).length + ' clients';
		}, [
			makeBtn('Lookup Now', 'cbi-button-action', runLookup),
			makeBtn('Clear', 'cbi-button-neutral', function() {
				cliBar.input.value = '';
				self.clientQuery = '';
				self.clientOverride = null;
				self.updateLive(slots, cur);
			})
		]);
		var clientsPane = E('div', { class: 'rtc-root' }, [
			widgetBox('Connected NTP / NTS Client Lookup (DHCP + ARP + Hosts + LuCI Hints)', clientsBadge, E('div', { class: 'rtc-root' }, [
				cliBar.node,
				clientsTblSlot
			]), false)
		]);

		var ctrlPane = this.buildControlsPane(toastEl, refreshNow);
		var tabs = this.buildTabs({ tracking: trackPane, sources: sourcesPane, ntpdata: ntpPane, clients: clientsPane, charts: chartsPane, controls: ctrlPane });

		this.registerPoll(function(ch) { cur = ch; self.updateLive(slots, cur); });
		this.updateLive(slots, cur);

		return E('div', { class: 'cbi-map' }, [
			E('h2', {}, 'Chrony NTP / NTS'),
			E('div', { class: 'rtc-root' }, [heroSlot, kpiSlot, tabs, trackPane, sourcesPane, ntpPane, clientsPane, chartsPane, ctrlPane])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
