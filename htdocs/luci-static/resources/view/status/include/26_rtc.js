'use strict';
'require baseclass';
'require rpc';

var callStatus = rpc.declare({ object: 'luci.rtc', method: 'status', expect: {} });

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

return baseclass.extend({
	title: _('Hardware RTC (DS3231)'),

	load: function() {
		return L.resolveDefault(callStatus(), null);
	},

	render: function(st) {
		if (!st || !st.ds3231)
			return E('div', { class: 'cbi-section' }, 'rtcd collector is not running.');

		var ds = prop(st, 'ds3231', {}), pps = prop(st, 'pps', {});
		var ntp = prop(st, 'ntp', {}), ee = prop(st, 'eeprom', {});
		var tempStr = (ds.temp_c != null ? Number(ds.temp_c).toFixed(2) + ' °C' : '—') +
			'  •  Aging ' + prop(ds, 'aging', 0) + ' (' + (prop(ds, 'aging', 0) * 0.1).toFixed(1) + ' ppm)' +
			'  •  32kHz ' + (prop(ds, 'en32khz', false) ? 'ON' : 'OFF');
		var ppsStr = prop(pps, 'ok', false) ?
			('Seq #' + prop(pps, 'seq', 0) + '  •  Offset ' + fmtUs(prop(pps, 'offset_us', null)) +
			'  •  Kernel Freq ' + Number(prop(ntp, 'freq_ppm', 0)).toFixed(3) + ' ppm') : 'Not active';
		var eeStr = prop(ee, 'ok', false) ?
			(prop(ee, 'used', 0) + ' / ' + prop(ee, 'size', 0) + ' B used  •  CRC32 0x' +
			(Number(prop(ee, 'crc32', 0)) >>> 0).toString(16).padStart(8, '0')) : 'Not present';

		return E('table', { class: 'table' }, [
			row('Status & Clock', fmtRtcStatus(ds, ntp)),
			row('TCXO Thermal & Trim', tempStr),
			row('1 Hz PPS & Discipline', ppsStr),
			row('AT24C32 EEPROM', eeStr)
		]);
	}
});
