'use strict';
'require view';
'require dom';
'require rpc';
'require poll';
'require ui';
'require uci';

var callStatus = rpc.declare({ object: 'luci.rtc', method: 'status', expect: {} });
var callHistory = rpc.declare({ object: 'luci.rtc', method: 'history', params: ['limit'], expect: {} });
var callEeprom = rpc.declare({ object: 'luci.rtc', method: 'eeprom', params: ['offset', 'len'], expect: {} });
var callExport = rpc.declare({ object: 'luci.rtc', method: 'export_jsonl', params: ['limit'], expect: {} });
var callAction = rpc.declare({
	object: 'luci.rtc',
	method: 'action',
	params: ['action', 'force', 'aging', 'sqw_rate', 'intcn', 'bbsqw', 'eosc_enable', 'en32khz',
		'alarm', 'enable', 'hour', 'min', 'sec', 'day_date', 'dy_dt', 'mask'],
	expect: {}
});

var SQW_RATES = ['1 Hz', '1.024 kHz', '4.096 kHz', '8.192 kHz'];
var REG_NAMES = [
	['0x00', 'Seconds (BCD)'], ['0x01', 'Minutes (BCD)'], ['0x02', 'Hours (12/24h)'],
	['0x03', 'Day of Week'], ['0x04', 'Date (BCD)'], ['0x05', 'Month / Century'],
	['0x06', 'Year (BCD)'], ['0x07', 'Alarm 1 Seconds'], ['0x08', 'Alarm 1 Minutes'],
	['0x09', 'Alarm 1 Hours'], ['0x0A', 'Alarm 1 Day/Date'], ['0x0B', 'Alarm 2 Minutes'],
	['0x0C', 'Alarm 2 Hours'], ['0x0D', 'Alarm 2 Day/Date'], ['0x0E', 'Control'],
	['0x0F', 'Control / Status'], ['0x10', 'Aging Offset'], ['0x11', 'Temp MSB'],
	['0x12', 'Temp LSB']
];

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

function hex2(v) {
	var n = Number(v || 0) & 0xff;
	return '0x' + (n < 16 ? '0' : '') + n.toString(16);
}

function hex8(v) {
	var s = (Number(v || 0) >>> 0).toString(16);
	while (s.length < 8)
		s = '0' + s;
	return '0x' + s;
}

function pad2(v) {
	var n = Math.floor(Number(v) || 0);
	return (n < 10 ? '0' : '') + n;
}

function fmtNum(v, dec, unit) {
	if (v == null || isNaN(v))
		return '—';
	var s = (dec != null) ? Number(v).toFixed(dec) : String(v);
	return unit ? (s + ' ' + unit) : s;
}

function fmtUtc(sec) {
	if (!sec || sec < 1700000000)
		return 'Invalid';
	return new Date(sec * 1000).toISOString().replace('T', ' ').replace('.000Z', ' UTC');
}

function fmtDrift(ms) {
	if (ms == null || isNaN(ms))
		return '—';
	var n = Number(ms);
	var sign = n > 0 ? '+' : '';
	if (Math.abs(n) >= 1000)
		return sign + (n / 1000).toFixed(2) + ' s';
	return sign + Math.round(n) + ' ms';
}

function fmtUs(us) {
	if (us == null || isNaN(us))
		return '—';
	var n = Number(us);
	var sign = n > 0 ? '+' : '';
	if (Math.abs(n) >= 1000)
		return sign + (n / 1000).toFixed(2) + ' ms';
	return sign + Math.round(n) + ' µs';
}

function fmtUptime(s) {
	if (s == null || isNaN(s))
		return '—';
	var d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600);
	var m = Math.floor((s % 3600) / 60), sec = Math.floor(s % 60);
	var p = [];
	if (d > 0) p.push(d + 'd');
	if (h > 0 || d > 0) p.push(h + 'h');
	p.push(m + 'm ' + sec + 's');
	return p.join(' ');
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

function meterBar(label, rightText, pct, tone) {
	var clamped = Math.max(0, Math.min(100, Number(pct) || 0));
	return E('div', { class: 'rtc-meter' }, [
		E('div', { class: 'rtc-meter-top' }, [E('span', {}, label), E('span', {}, rightText)]),
		E('div', { class: 'rtc-meter-track' }, [
			E('div', { class: 'rtc-meter-fill ' + (tone || ''), style: 'width:' + clamped.toFixed(1) + '%' })
		])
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
	if (max - min < 0.01) {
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

function sparkWidget(values, color, lo, hi) {
	var pts = values.filter(function(v) { return v != null && !isNaN(v); });
	if (pts.length < 2)
		return E('div', { class: 'rtc-spark-wrap' }, [E('div', { class: 'rtc-spark-empty' }, 'Collecting samples...')]);
	var built = buildAreaSvg(pts, 240, 38, color, lo, hi, false);
	return E('div', { class: 'rtc-spark-wrap' }, [built.svg]);
}

function seriesCol(hist, idx) {
	return (hist || []).map(function(row) { return at(row, idx, null); });
}

function kpiPair(l1, v1, l2, v2) {
	return E('div', { class: 'rtc-kpi-pair' }, [
		E('div', {}, [E('div', { class: 'rtc-kpi-item-lbl' }, l1), E('div', { class: 'rtc-kpi-item-val' }, v1)]),
		E('div', {}, [E('div', { class: 'rtc-kpi-item-lbl' }, l2), E('div', { class: 'rtc-kpi-item-val' }, v2)])
	]);
}

function heroTags(st) {
	var ds = prop(st, 'ds3231', {}), pps = prop(st, 'pps', {}), ntp = prop(st, 'ntp', {});
	var ppsActive = !!prop(pps, 'ok', false) && !prop(ds, 'intcn', false) && prop(ds, 'sqw_rate', 0) === 0;
	return E('div', { class: 'rtc-hero-tags' }, [
		flagPill(prop(ds, 'ok', false), 'I2C Online', 'I2C Error', 'ok', 'err'),
		flagPill(!prop(ds, 'osf', true), 'Battery OK (OSF=0)', 'OSF Set (Battery)', 'ok', 'err'),
		flagPill(ppsActive, '1 Hz PPS Active', 'PPS Inactive', 'info', 'warn'),
		flagPill(prop(ntp, 'synced', false), 'Kernel NTP Synced', 'NTP Unsynced', 'ok', 'warn')
	]);
}

function renderHero(st, actionsNode, refreshLabel) {
	var ok = !!prop(st, 'ok', false);
	var ds = prop(st, 'ds3231', {}), kr = prop(st, 'kernel_rtc', {});
	var sub = 'i2c-' + prop(st, 'i2c_bus', 0) + ' @ ' + hex2(prop(st, 'i2c_addr', 0x68)) +
		'  •  ' + prop(st, 'rtc_dev', '/dev/rtc0') + ' (' + prop(kr, 'name', 'ds3231') + ')' +
		'  •  ' + prop(st, 'history_count', 0) + '/' + prop(st, 'history_cap', 300) + ' samples' +
		'  •  ' + refreshLabel;

	return E('div', { class: 'rtc-box' }, [
		E('div', { class: 'rtc-hero' }, [
			E('div', { class: 'rtc-hero-id' }, [
				E('span', { class: 'rtc-dot' + (ok ? ' online' : '') }),
				E('div', {}, [
					E('div', { class: 'rtc-hero-title' }, 'DS3231 Precision TCXO RTC  —  ' + fmtUtc(prop(ds, 'rtc_epoch', 0))),
					E('div', { class: 'rtc-hero-meta' }, sub)
				])
			]),
			heroTags(st),
			actionsNode
		])
	]);
}

function renderClockKpi(st, hist) {
	var ds = prop(st, 'ds3231', {});
	var drift = prop(ds, 'drift_ms', null);
	var tone = (drift != null && Math.abs(drift) > 2000) ? 'warn' : 'ok';
	var sysS = Math.floor(prop(ds, 'sys_ms', 0) / 1000);

	return widgetBox('RTC vs System Clock', pill(fmtDrift(drift), tone), E('div', { class: 'rtc-kpi-body' }, [
		kpiPair('Clock Drift', fmtDrift(drift), 'RTC Epoch', String(prop(ds, 'rtc_epoch', '—'))),
		E('div', { class: 'rtc-kpi-foot' }, [
			E('span', {}, 'Sys UTC: ' + fmtUtc(sysS)),
			E('span', {}, 'hctosys: ' + (prop(prop(st, 'kernel_rtc', {}), 'hctosys', false) ? 'Yes' : 'No'))
		]),
		sparkWidget(seriesCol(hist, 2), '#4da1c0', null, null)
	]), true);
}

function renderTempKpi(st, hist) {
	var ds = prop(st, 'ds3231', {});
	var t = prop(ds, 'temp_c', null);
	var ag = prop(ds, 'aging', 0);
	var pct = (t != null) ? ((t - 10) / 75) * 100 : 0;
	var tone = (t != null && t >= 70) ? 'err' : ((t != null && t >= 58) ? 'warn' : 'ok');

	return widgetBox('TCXO Die Temperature', pill(tone === 'err' ? 'Hot' : (tone === 'warn' ? 'Warm' : 'Normal'), tone),
		E('div', { class: 'rtc-kpi-body' }, [
			kpiPair('DS3231 TCXO', fmtNum(t, 2, '°C'), 'Aging Trim', ag + ' (' + fmtNum(ag * 0.1, 1, 'ppm') + ')'),
			meterBar('Operating Range (-40..+85 °C)', fmtNum(t, 2, '°C') + ' / 85 °C', pct, tone),
			sparkWidget(seriesCol(hist, 1), '#e0a800', 20, 75)
		]), true);
}

function renderPpsKpi(st, hist) {
	var ds = prop(st, 'ds3231', {}), pps = prop(st, 'pps', {});
	var sqw = SQW_RATES[prop(ds, 'sqw_rate', 0)] || '1 Hz';
	var mode = prop(ds, 'intcn', false) ? 'INT (Alarm)' : ('SQW ' + sqw);
	var ok = !!prop(pps, 'ok', false);

	return widgetBox('1 Hz PPS & SQW Output', pill(mode, ok ? 'info' : 'mut'), E('div', { class: 'rtc-kpi-body' }, [
		kpiPair('PPS Phase', ok ? fmtUs(prop(pps, 'offset_us', null)) : 'N/A', 'Assert Seq', ok ? ('#' + prop(pps, 'seq', 0)) : '—'),
		E('div', { class: 'rtc-kpi-foot' }, [
			E('span', {}, '32 kHz Pin: ' + (prop(ds, 'en32khz', false) ? 'Enabled' : 'Disabled')),
			E('span', {}, 'BBSQW: ' + (prop(ds, 'bbsqw', false) ? 'On' : 'Off'))
		]),
		sparkWidget(seriesCol(hist, 3), '#8e5bd8', null, null)
	]), true);
}

function renderHealthKpi(st, hist) {
	var ds = prop(st, 'ds3231', {}), ntp = prop(st, 'ntp', {}), ee = prop(st, 'eeprom', {});
	var osf = !!prop(ds, 'osf', true);
	var synced = !!prop(ntp, 'synced', false);

	return widgetBox('Battery, NTP & EEPROM', flagPill(!osf, 'VBAT Healthy', 'OSF Fault', 'ok', 'err'),
		E('div', { class: 'rtc-kpi-body' }, [
			kpiPair('Kernel Freq', fmtNum(prop(ntp, 'freq_ppm', null), 3, 'ppm'), 'NTP Est Err', fmtUs(prop(ntp, 'esterr_us', null))),
			E('div', { class: 'rtc-kpi-foot' }, [
				E('span', {}, 'NTP: ' + (synced ? 'Disciplined' : 'Unsynced')),
				E('span', {}, 'AT24C32: ' + (prop(ee, 'ok', false) ? (prop(ee, 'used', 0) + '/' + prop(ee, 'size', 0) + ' B') : 'N/A'))
			]),
			sparkWidget(seriesCol(hist, 4), '#00ac59', null, null)
		]), true);
}

function fmtAlarmSummary(a, hasSec) {
	if (!a)
		return '—';
	var timeStr = pad2(a.h) + ':' + pad2(a.m) + (hasSec ? (':' + pad2(a.s)) : '');
	var ddStr = (a.dy_dt ? 'DoW ' : 'Date ') + a.dd;
	return E('div', { class: 'rtc-pill-row' }, [
		flagPill(a.en, 'Enabled', 'Disabled', 'ok', 'mut'),
		flagPill(a.flag, 'TRIGGERED', 'Idle', 'warn', 'mut'),
		E('span', {}, timeStr + ' • ' + ddStr + ' • mask ' + hex2(a.mask))
	]);
}

function renderOverviewBoxes(st) {
	var ds = prop(st, 'ds3231', {}), pps = prop(st, 'pps', {});
	var ntp = prop(st, 'ntp', {}), dm = prop(st, 'daemon', {}), kr = prop(st, 'kernel_rtc', {});

	var clkBox = widgetBox('Clock, PPS & Kernel Discipline', flagPill(prop(ntp, 'synced', false), 'Synced', 'Unsynced', 'ok', 'warn'), kvRows([
		['DS3231 Hardware UTC', fmtUtc(prop(ds, 'rtc_epoch', 0))],
		['System Kernel UTC', fmtUtc(Math.floor(prop(ds, 'sys_ms', 0) / 1000))],
		['RTC − System Drift', fmtDrift(prop(ds, 'drift_ms', null))],
		['Kernel adjtimex', 'Freq ' + fmtNum(prop(ntp, 'freq_ppm', null), 3, 'ppm') +
			' • Off ' + fmtUs(prop(ntp, 'offset_us', null)) +
			' • Est/Max ' + fmtUs(prop(ntp, 'esterr_us', null)) + '/' + fmtUs(prop(ntp, 'maxerr_us', null))],
		['PPS Assert (/dev/pps0)', prop(pps, 'ok', false) ?
			(prop(pps, 'sec', 0) + '.' + String(prop(pps, 'nsec', 0)).padStart(9, '0') + ' #' + prop(pps, 'seq', 0) +
			' (' + fmtUs(prop(pps, 'offset_us', 0)) + ')') : 'Unavailable'],
		['Kernel RTC Driver', prop(kr, 'name', '—') + ' • hctosys=' + (prop(kr, 'hctosys', false) ? '1' : '0') +
			' • max_freq=' + prop(kr, 'max_freq', 0) + ' Hz'],
		['rtcd Daemon', 'Up ' + fmtUptime(prop(dm, 'up_s', 0)) + ' • Polls ' + prop(dm, 'polls', 0) +
			' • AutoSync ' + (prop(st, 'auto_sync_s', 0) > 0 ? (prop(st, 'auto_sync_s', 0) + 's') : 'Off') +
			' • Syncs ' + prop(dm, 'syncs_ok', 0) + ' (Err ' + prop(dm, 'syncs_err', 0) + ')']
	]), true);

	var ctrlBox = widgetBox('DS3231 Hardware Flags, Output & Alarms', flagPill(!prop(ds, 'osf', true), 'OSF Clear', 'OSF Set', 'ok', 'err'), kvRows([
		['Battery Oscillator (EOSC)', flagPill(!prop(ds, 'eosc_stopped', false), 'Running on VBAT', 'Stopped on VBAT', 'ok', 'err')],
		['Oscillator Stop Flag (OSF)', flagPill(!prop(ds, 'osf', true), 'Clear (Time Valid)', 'Set (Power Lost)', 'ok', 'err')],
		['INT/SQW Pin Mode', E('div', { class: 'rtc-pill-row' }, [
			flagPill(!prop(ds, 'intcn', false), 'SQW Output', 'Alarm Interrupt', 'info', 'warn'),
			pill(SQW_RATES[prop(ds, 'sqw_rate', 0)] || '1 Hz', 'mut'),
			flagPill(prop(ds, 'bbsqw', false), 'BBSQW On', 'BBSQW Off', 'info', 'mut')
		])],
		['32.768 kHz Output & TCXO', E('div', { class: 'rtc-pill-row' }, [
			flagPill(prop(ds, 'en32khz', false), '32kHz ON', '32kHz OFF', 'info', 'mut'),
			flagPill(prop(ds, 'busy', false), 'TCXO Busy', 'TCXO Idle', 'warn', 'ok'),
			pill('Temp ' + fmtNum(prop(ds, 'temp_c', null), 2, '°C'), 'mut')
		])],
		['Aging Offset (0x10)', prop(ds, 'aging', 0) + ' LSB  (' + fmtNum(prop(ds, 'aging', 0) * 0.1, 1, 'ppm') + ' @ 25 °C)'],
		['Alarm 1 (0x07–0x0A)', fmtAlarmSummary(prop(ds, 'a1', null), true)],
		['Alarm 2 (0x0B–0x0D)', fmtAlarmSummary(prop(ds, 'a2', null), false)]
	]), true);

	return E('div', { class: 'rtc-root' }, [
		E('div', { class: 'rtc-grid-2' }, [clkBox, ctrlBox]),
		renderRegTable(prop(ds, 'regs', []))
	]);
}

function renderRegTable(regs) {
	var rows = REG_NAMES.map(function(meta, idx) {
		var val = at(regs, idx, 0);
		var bin = (val & 0xff).toString(2).padStart(8, '0');
		return E('tr', {}, [
			E('td', {}, meta[0]),
			E('td', {}, meta[1]),
			E('td', {}, hex2(val)),
			E('td', {}, String(val)),
			E('td', {}, '0b' + bin)
		]);
	});
	var tbl = E('table', { class: 'rtc-reg-grid' }, [
		E('tr', {}, [
			E('th', {}, 'Addr'), E('th', {}, 'Register'), E('th', {}, 'Hex'),
			E('th', {}, 'Dec'), E('th', {}, 'Bits (7..0)')
		])
	].concat(rows));
	return widgetBox('DS3231 Live I2C Register Map (0x00–0x12)', pill('19 bytes', 'mut'), tbl, true);
}

function renderLargeChartBox(title, unit, dec, values, color, lo, hi) {
	var pts = values.filter(function(v) { return v != null && !isNaN(v); });
	if (pts.length < 2)
		return widgetBox(title, pill('Waiting', 'mut'), E('div', { class: 'rtc-spark-empty' }, 'Collecting samples...'), false);
	var built = buildAreaSvg(pts, 460, 150, color, lo, hi, true);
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
		renderLargeChartBox('DS3231 TCXO Die Temperature', '°C', 2, seriesCol(hist, 1), '#e0a800', 20, 75),
		renderLargeChartBox('RTC − System Clock Drift', 'ms', 0, seriesCol(hist, 2), '#4da1c0', null, null),
		renderLargeChartBox('1 Hz PPS Phase Offset', 'µs', 0, seriesCol(hist, 3), '#8e5bd8', null, null),
		renderLargeChartBox('Kernel Clock Frequency Trim', 'ppm', 3, seriesCol(hist, 4), '#00ac59', null, null)
	]);
}

function formatHexDump(hexStr, baseOff) {
	if (!hexStr)
		return 'No EEPROM data loaded.';
	var lines = [];
	for (var i = 0; i < hexStr.length; i += 32) {
		var addr = (baseOff + i / 2).toString(16).padStart(4, '0');
		var hexCols = [], asc = '';
		for (var j = 0; j < 32; j += 2) {
			if (i + j + 2 <= hexStr.length) {
				var b = hexStr.slice(i + j, i + j + 2);
				var v = parseInt(b, 16);
				hexCols.push(b);
				asc += (v >= 0x20 && v < 0x7f) ? String.fromCharCode(v) : '.';
			} else {
				hexCols.push('  ');
			}
		}
		lines.push(addr + ':  ' + hexCols.slice(0, 8).join(' ') + '  ' + hexCols.slice(8).join(' ') + '  |' + asc + '|');
	}
	return lines.join('\n');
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
	activeTab: 'overview',
	eepromOff: 0,
	eepromHex: '',
	refreshLabel: 'Refresh (LuCI)',

	load: function() {
		loadStylesheet();
		return Promise.all([callStatus(), callHistory(300), callEeprom(0, 256), L.resolveDefault(uci.load('rtc'), null)]);
	},

	runAction: function(opts, toastEl, refreshCb) {
		var o = opts || {};
		toastEl.textContent = 'Running ' + o.action + '...';
		return callAction(o.action, o.force, o.aging, o.sqw_rate, o.intcn, o.bbsqw, o.eosc_enable, o.en32khz,
			o.alarm, o.enable, o.hour, o.min, o.sec, o.day_date, o.dy_dt, o.mask).then(function(res) {
			toastEl.textContent = (res && res.ok ? 'OK: ' : 'Error: ') + prop(res, 'msg', 'done');
			if (refreshCb)
				refreshCb();
		}).catch(function(e) {
			toastEl.textContent = 'RPC error: ' + e.message;
		});
	},

	exportJsonl: function(toastEl) {
		toastEl.textContent = 'Exporting JSONL...';
		return callExport(600).then(function(res) {
			var blob = new Blob([prop(res, 'jsonl', '')], { type: 'application/x-ndjson' });
			var url = URL.createObjectURL(blob);
			var a = document.createElement('a');
			a.href = url;
			a.download = 'ds3231-rtc-telemetry-' + Date.now() + '.jsonl';
			a.click();
			URL.revokeObjectURL(url);
			toastEl.textContent = 'Exported JSONL.';
		});
	},

	buildHeroActions: function(toastEl, refreshCb) {
		var self = this;
		return E('div', { class: 'rtc-hero-actions' }, [
			makeBtn('Sync Sys → RTC', 'cbi-button-apply', function() { self.runAction({ action: 'sync_sys_to_rtc' }, toastEl, refreshCb); }),
			makeBtn('Force TCXO Conv', 'cbi-button-action', function() { self.runAction({ action: 'force_conv' }, toastEl, refreshCb); }),
			makeBtn('Export JSONL', 'cbi-button-positive', function() { self.exportJsonl(toastEl); }),
			toastEl
		]);
	},

	buildControlPane: function(toastEl, refreshCb, st) {
		var self = this;
		var ds = prop(st, 'ds3231', {});
		var agInput = E('input', { type: 'number', min: -128, max: 127, value: prop(ds, 'aging', 0), class: 'rtc-num-input' });
		var rateSel = E('select', {}, SQW_RATES.map(function(lbl, idx) {
			return E('option', { value: String(idx), selected: idx === prop(ds, 'sqw_rate', 0) ? 'selected' : null }, lbl);
		}));

		var syncBox = widgetBox('Clock Sync & Status Flags', pill('Direct I2C / /dev/rtc0', 'info'), E('div', { class: 'rtc-ctrl-list' }, [
			ctrlRow('Write System UTC → DS3231', 'Writes NTP-disciplined system UTC time to hardware RTC (guarded against unsynced time).', [
				makeBtn('Sync Sys → RTC', 'cbi-button-apply', function() { self.runAction({ action: 'sync_sys_to_rtc', force: false }, toastEl, refreshCb); }),
				makeBtn('Force Write', 'cbi-button-neutral', function() { self.runAction({ action: 'sync_sys_to_rtc', force: true }, toastEl, refreshCb); })
			]),
			ctrlRow('Restore DS3231 → System UTC', 'Sets Linux system clock from battery-backed DS3231 (refuses if OSF is set).', [
				makeBtn('Sync RTC → Sys', 'cbi-button-neutral', function() { self.runAction({ action: 'sync_rtc_to_sys', force: false }, toastEl, refreshCb); })
			]),
			ctrlRow('TCXO Temperature Conversion', 'Triggers immediate DS3231 temperature measurement & crystal compensation (CONV bit).', [
				makeBtn('Force TCXO Convert', 'cbi-button-action', function() { self.runAction({ action: 'force_conv' }, toastEl, refreshCb); })
			]),
			ctrlRow('Clear Status Register Flags', 'Clear Oscillator Stop Flag (after setting valid time) or latched Alarm 1/2 flags.', [
				makeBtn('Clear OSF', 'cbi-button-neutral', function() { self.runAction({ action: 'clear_osf' }, toastEl, refreshCb); }),
				makeBtn('Clear Alarms', 'cbi-button-neutral', function() { self.runAction({ action: 'clear_alarms' }, toastEl, refreshCb); })
			])
		]), false);

		var hwBox = widgetBox('Oscillator Trim & SQW Output', pill('Regs 0x0E / 0x0F / 0x10', 'mut'), E('div', { class: 'rtc-ctrl-list' }, [
			ctrlRow('Aging Offset (-128..+127)', 'Fine crystal frequency trim (~0.1 ppm/LSB at 25 °C; positive slows oscillator).', [
				E('div', { class: 'control-group' }, [
					agInput,
					makeBtn('Apply Trim', 'cbi-button-apply', function() {
						self.runAction({ action: 'set_aging', aging: Number(agInput.value) || 0 }, toastEl, refreshCb);
					})
				])
			]),
			ctrlRow('SQW Pin Frequency (1 Hz for PPS)', 'Set SQW output frequency (keep 1 Hz + SQW mode for Pin-12 PPS discipline).', [
				E('div', { class: 'control-group' }, [
					rateSel,
					makeBtn('Set SQW', 'cbi-button-apply', function() {
						self.runAction({
							action: 'set_ctrl', sqw_rate: Number(rateSel.value) || 0,
							intcn: false, bbsqw: !!prop(ds, 'bbsqw', false),
							eosc_enable: !prop(ds, 'eosc_stopped', false), en32khz: !!prop(ds, 'en32khz', true)
						}, toastEl, refreshCb);
					})
				])
			]),
			ctrlRow('32.768 kHz Pin & BBSQW Quick Toggles', 'Toggle 32 kHz pin or Battery-Backed SQW output.', [
				makeBtn('32kHz ON', 'cbi-button-neutral', function() {
					self.runAction({ action: 'set_ctrl', sqw_rate: prop(ds, 'sqw_rate', 0), intcn: !!prop(ds, 'intcn', false), bbsqw: !!prop(ds, 'bbsqw', false), eosc_enable: true, en32khz: true }, toastEl, refreshCb);
				}),
				makeBtn('32kHz OFF', 'cbi-button-neutral', function() {
					self.runAction({ action: 'set_ctrl', sqw_rate: prop(ds, 'sqw_rate', 0), intcn: !!prop(ds, 'intcn', false), bbsqw: !!prop(ds, 'bbsqw', false), eosc_enable: true, en32khz: false }, toastEl, refreshCb);
				})
			])
		]), false);

		return E('div', { class: 'rtc-grid-2' }, [syncBox, hwBox]);
	},

	buildEepromPane: function(st, dumpPre, pageLbl) {
		var self = this;
		var ee = prop(st, 'eeprom', {});
		var sz = prop(ee, 'size', 4096) || 4096;

		function loadPage(off) {
			var next = Math.max(0, Math.min(Math.max(0, sz - 256), off));
			self.eepromOff = next;
			return callEeprom(next, 256).then(function(res) {
				self.eepromHex = prop(res, 'hex', '');
				dumpPre.textContent = formatHexDump(self.eepromHex, next);
				pageLbl.textContent = 'Offset ' + hex2(next >> 8) + hex2(next & 0xff).slice(2) + ' .. ' + (next + 255) + ' / ' + sz + ' B';
			});
		}

		var metaBox = widgetBox('AT24C32 I2C EEPROM (0x57)', flagPill(prop(ee, 'ok', false), 'Present', 'Not Found', 'ok', 'mut'), kvRows([
			['Device Capacity', prop(ee, 'size', 0) + ' bytes (4 KiB)'],
			['Non-Erased Bytes (!= 0xFF)', prop(ee, 'used', 0) + ' / ' + prop(ee, 'size', 0) + ' bytes'],
			['Whole-Chip CRC32', prop(ee, 'ok', false) ? hex8(prop(ee, 'crc32', 0)) : '—']
		]), true);

		var nav = E('div', { class: 'rtc-ctrl-btns' }, [
			makeBtn('« 0x0000', 'cbi-button-neutral', function() { loadPage(0); }),
			makeBtn('‹ Prev 256B', 'cbi-button-neutral', function() { loadPage(self.eepromOff - 256); }),
			pageLbl,
			makeBtn('Next 256B ›', 'cbi-button-neutral', function() { loadPage(self.eepromOff + 256); }),
			makeBtn('Refresh', 'cbi-button-action', function() { loadPage(self.eepromOff); })
		]);

		return E('div', { class: 'rtc-root' }, [
			metaBox,
			widgetBox('Read-Only Hex & ASCII Inspector', nav, dumpPre, true)
		]);
	},

	buildTabs: function(panes) {
		var self = this;
		var defs = [
			['overview', 'Overview & Registers'],
			['charts', 'Live Charts'],
			['control', 'Controls & Calibration'],
			['eeprom', 'AT24C32 EEPROM']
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

	appendSample: function(st) {
		var ds = prop(st, 'ds3231', null), pps = prop(st, 'pps', {}), ntp = prop(st, 'ntp', {});
		if (!ds)
			return;
		var ts = Math.floor(prop(ds, 'sys_ms', Date.now()) / 1000);
		if (this.hist.length > 0 && this.hist[this.hist.length - 1][0] === ts)
			return;
		this.hist.push([ts, prop(ds, 'temp_c', null), prop(ds, 'drift_ms', 0),
			prop(pps, 'offset_us', 0), prop(ntp, 'freq_ppm', 0), prop(pps, 'ok', false) ? 1 : 0, prop(ds, 'osf', false) ? 1 : 0]);
		if (this.hist.length > prop(st, 'history_cap', 300))
			this.hist.shift();
	},

	updateLive: function(slots, st) {
		var s = st || {};
		this.appendSample(s);
		dom.content(slots.hero, renderHero(s, slots.heroActions, this.refreshLabel));
		dom.content(slots.kpis, E('div', { class: 'rtc-kpi-grid' }, [
			renderClockKpi(s, this.hist),
			renderTempKpi(s, this.hist),
			renderPpsKpi(s, this.hist),
			renderHealthKpi(s, this.hist)
		]));
		dom.content(slots.overview, renderOverviewBoxes(s));
		dom.content(slots.charts, renderChartsGrid(this.hist));
	},

	registerPoll: function(onState) {
		var customS = Number((uci.get && uci.get('rtc', 'main', 'ui_refresh_s')) || 0);
		var luciIv = (L.env && L.env.pollinterval) ? L.env.pollinterval : 5;
		var fn = function() { return callStatus().then(function(st) { onState(st || {}); }); };
		if (customS >= 1 && customS <= 60) {
			this.refreshLabel = 'Refresh ' + customS + 's (Custom)';
			poll.add(fn, customS);
		} else {
			this.refreshLabel = 'Refresh ' + luciIv + 's (LuCI)';
			poll.add(fn);
		}
	},

	render: function(data) {
		var self = this;
		var curState = data[0] || {};
		this.hist = (data[1] && Array.isArray(data[1].samples)) ? data[1].samples : [];
		this.eepromHex = prop(data[2], 'hex', '');

		var toastEl = E('span', { class: 'rtc-toast' }, '');
		var heroSlot = E('div', {}), kpiSlot = E('div', {});
		var overviewPane = E('div', {}), chartsPane = E('div', {});
		var dumpPre = E('pre', { class: 'rtc-hex-dump' }, formatHexDump(this.eepromHex, 0));
		var pageLbl = E('span', { class: 'rtc-box-sub' }, 'Offset 0x0000 .. 255');
		var eepromPane = this.buildEepromPane(curState, dumpPre, pageLbl);
		var slots = { hero: heroSlot, heroActions: null, kpis: kpiSlot, overview: overviewPane, charts: chartsPane };
		var refreshNow = function() { return callStatus().then(function(st) { curState = st || {}; self.updateLive(slots, curState); }); };
		slots.heroActions = this.buildHeroActions(toastEl, refreshNow);
		var controlPane = this.buildControlPane(toastEl, refreshNow, curState);
		var tabs = this.buildTabs({ overview: overviewPane, charts: chartsPane, control: controlPane, eeprom: eepromPane });

		this.registerPoll(function(st) { curState = st; self.updateLive(slots, curState); });
		this.updateLive(slots, curState);

		return E('div', { class: 'cbi-map' }, [
			E('h2', {}, 'Hardware RTC (DS3231)'),
			E('div', { class: 'rtc-root' }, [heroSlot, kpiSlot, tabs, overviewPane, chartsPane, controlPane, eepromPane])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
