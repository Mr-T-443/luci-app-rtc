'use strict';
'require baseclass';
'require rpc';

var callStatus = rpc.declare({ object: 'luci.rtc', method: 'status', expect: {} });
var callChrony = rpc.declare({ object: 'luci.rtc', method: 'chrony', params: ['history'], expect: {} });

function prop(obj, key, def) {
	return (obj && obj[key] != null) ? obj[key] : def;
}

function row(label, value) {
	return E('tr', { class: 'tr' }, [
		E('td', { class: 'td left', width: '33%' }, label),
		E('td', { class: 'td left' }, value)
	]);
}

function badge(text, cls) {
	return E('span', { class: 'label ' + (cls || '') }, text);
}

function fmtUtc(sec) {
	if (!sec || sec < 1700000000)
		return 'Invalid';
	return new Date(sec * 1000).toISOString().replace('T', ' ').replace('.000Z', ' UTC');
}

function fmtDrift(ms) {
	if (ms == null || isNaN(ms))
		return '—';
	var n = Number(ms), s = n > 0 ? '+' : '';
	return (Math.abs(n) >= 1000) ? (s + (n / 1000).toFixed(2) + ' s') : (s + Math.round(n) + ' ms');
}

function fmtUs(us) {
	if (us == null || isNaN(us))
		return '—';
	var n = Number(us), s = n > 0 ? '+' : '';
	return (Math.abs(n) >= 1000) ? (s + (n / 1000).toFixed(2) + ' ms') : (s + Math.round(n) + ' µs');
}

function fmtRtcStatus(ds, ntp) {
	var osf = !!prop(ds, 'osf', true);
	var ok = !!prop(ds, 'ok', false);
	var synced = !!prop(ntp, 'synced', false);
	return E('span', {}, [
		badge(ok ? 'DS3231 ONLINE' : 'I2C ERROR', ok ? 'success' : 'warning'),
		' ',
		badge(osf ? 'OSF FAULT' : 'BATTERY OK', osf ? 'warning' : 'notice'),
		' ',
		badge(synced ? 'NTP SYNCED' : 'NTP UNSYNCED', synced ? 'important' : 'warning'),
		'  ' + fmtUtc(prop(ds, 'rtc_epoch', 0)) + '  (Drift ' + fmtDrift(prop(ds, 'drift_ms', null)) + ')'
	]);
}

function fmtTempTrim(ds) {
	var t = (ds.temp_c != null) ? (Number(ds.temp_c).toFixed(2) + ' °C') : '—';
	var ag = prop(ds, 'aging', 0);
	return t + '  •  Aging ' + ag + ' (' + (ag * 0.1).toFixed(1) + ' ppm)  •  32kHz ' + (prop(ds, 'en32khz', false) ? 'ON' : 'OFF');
}

function fmtPpsRow(pps, ntp) {
	if (!prop(pps, 'ok', false))
		return 'Not active';
	return 'Seq #' + prop(pps, 'seq', 0) + '  •  Offset ' + fmtUs(prop(pps, 'offset_us', null)) +
		'  •  Kernel Freq ' + Number(prop(ntp, 'freq_ppm', 0)).toFixed(3) + ' ppm';
}

function fmtEepromRow(ee) {
	if (!prop(ee, 'ok', false))
		return 'Not present';
	var crc = (Number(prop(ee, 'crc32', 0)) >>> 0).toString(16).padStart(8, '0');
	return prop(ee, 'used', 0) + ' / ' + prop(ee, 'size', 0) + ' B used  •  CRC32 0x' + crc;
}

function fmtChronyRow(ch) {
	var tr = prop(ch, 'tracking', {});
	var act = prop(ch, 'activity', {});
	var cls = (prop(ch, 'clients', []) || []).filter(function(c) { return prop(c, 'ntp_pkts', 0) > 0; });
	var offUs = (tr.sys_offset_s != null) ? (tr.sys_offset_s * 1e6) : null;
	var rmsUs = (tr.rms_offset_s != null) ? (tr.rms_offset_s * 1e6) : null;
	return E('span', {}, [
		badge('S' + prop(tr, 'stratum', '?'), 'success'),
		' ',
		badge(prop(ch, 'nts_active', 0) + ' NTS', 'notice'),
		'  ' + prop(tr, 'ref_name', '—') +
		'  •  Off ' + fmtUs(offUs) + ' (RMS ' + fmtUs(rmsUs) + ')' +
		'  •  ' + prop(act, 'online', 0) + ' online  •  ' + cls.length + ' LAN clients'
	]);
}

return baseclass.extend({
	title: _('Hardware RTC (DS3231) & Chrony NTP'),

	load: function() {
		return Promise.all([
			L.resolveDefault(callStatus(), null),
			L.resolveDefault(callChrony(false), null)
		]);
	},

	render: function(data) {
		var st = Array.isArray(data) ? data[0] : data;
		var ch = Array.isArray(data) ? data[1] : null;
		if (!st || !st.ds3231)
			return E('div', { class: 'cbi-section' }, 'rtcd collector is not running.');

		var ds = prop(st, 'ds3231', {}), ntp = prop(st, 'ntp', {});
		var rows = [
			row('DS3231 Status & Clock', fmtRtcStatus(ds, ntp)),
			row('TCXO Thermal & Trim', fmtTempTrim(ds)),
			row('1 Hz PPS & Discipline', fmtPpsRow(prop(st, 'pps', {}), ntp)),
			row('AT24C32 EEPROM', fmtEepromRow(prop(st, 'eeprom', {})))
		];
		if (ch && ch.ok && ch.tracking)
			rows.push(row('Chrony NTP / NTS', fmtChronyRow(ch)));
		return E('table', { class: 'table' }, rows);
	}
});
