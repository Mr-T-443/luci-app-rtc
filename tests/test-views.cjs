'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function makeEl(tag, attrs, children) {
	return {
		tag,
		attrs: attrs || {},
		style: {},
		className: (attrs && attrs.class) || '',
		children: Array.isArray(children) ? children : (children != null ? [children] : []),
		setAttribute(k, v) { this.attrs[k] = String(v); },
		addEventListener() {},
		appendChild(c) { this.children.push(c); }
	};
}

function loadLuciModule(filePath, rpcImpl) {
	const code = fs.readFileSync(filePath, 'utf8');
	let exported = null;
	const mods = {
		dom: { content: (el, kids) => { el.children = Array.isArray(kids) ? kids : [kids]; return el; } },
		view: { extend: (obj) => { exported = obj; return obj; } },
		baseclass: { extend: (obj) => { exported = obj; return obj; } },
		rpc: { declare: (spec) => (...args) => Promise.resolve(rpcImpl(spec, args)) },
		poll: { add: (fn, iv) => { sandbox._pollFn = fn; sandbox._pollIv = iv; } },
		ui: { showModal: () => {}, hideModal: () => {} },
		uci: { load: () => Promise.resolve(), get: () => '0' },
		form: {
			Map: function(cfg, title, desc) {
				this.cfg = cfg; this.title = title; this.desc = desc; this.sections = [];
				this.section = function() {
					const sec = {
						tabs: [], options: [],
						tab: function(id, label) { this.tabs.push({ id, label }); },
						taboption: function(tab, cls, name, label) {
							const o = { tab, name, label, values: [], value: function(k, v) { this.values.push([k, v]); }, depends: () => {} };
							this.options.push(o);
							return o;
						}
					};
					this.sections.push(sec);
					return sec;
				};
				this.render = function() { return makeEl('div', { class: 'cbi-map' }, this.sections); };
			},
			NamedSection: function() {},
			Flag: function() {},
			Value: function() {},
			ListValue: function() {}
		}
	};
	const headEl = makeEl('head', {}, []);
	const sandbox = {
		_: (s) => s,
		E: makeEl,
		document: {
			getElementById: () => null,
			querySelector: (sel) => (sel === 'head' ? headEl : null),
			createElementNS: (ns, tag) => makeEl(tag, { xmlns: ns }, [])
		},
		L: {
			env: { resource_version: 'test', pollinterval: 5 },
			resource: (p) => '/luci-static/resources/' + p,
			resolveDefault: (p, def) => Promise.resolve(p).catch(() => def)
		},
		Promise, Date, Math, Number, String, Array, Object, JSON, isNaN, parseInt, URL, Blob: function() {}
	};
	for (const m of code.matchAll(/^['"]require\s+([A-Za-z0-9_.-]+)['"];?$/gm)) {
		const name = m[1];
		if (!mods[name])
			throw new Error(`Unknown LuCI module required in ${filePath}: ${name}`);
		sandbox[name] = mods[name];
	}
	vm.runInNewContext(`(function(){\n${code}\n})()`, sandbox, { filename: filePath });
	return { mod: exported, sandbox };
}

const sampleStatus = {
	ok: true,
	now_ms: 1797671811000,
	i2c_bus: 0,
	i2c_addr: 104,
	rtc_dev: '/dev/rtc0',
	poll_s: 2,
	auto_sync_s: 10800,
	history_count: 2,
	history_cap: 300,
	daemon: { up_s: 120, polls: 60, i2c_err: 0, syncs_ok: 1, syncs_err: 0, last_sync_s: 1797671000, actions: 0 },
	ds3231: {
		ok: true, rtc_epoch: 1797671811, sys_ms: 1797671811120, drift_ms: 12, temp_c: 49.75,
		aging: 0, eosc_stopped: false, bbsqw: false, conv: false, sqw_rate: 0, intcn: false,
		osf: false, en32khz: true, busy: false,
		a1: { en: false, flag: false, dy_dt: false, h: 0, m: 0, s: 0, dd: 1, mask: 0 },
		a2: { en: false, flag: false, dy_dt: false, h: 0, m: 0, s: 0, dd: 1, mask: 0 },
		regs: [0x59, 0x45, 0x08, 0x07, 0x19, 0x12, 0x26, 0, 0, 0, 8, 0, 0, 0, 0, 8, 0, 0x31, 0xc0]
	},
	kernel_rtc: { ok: true, name: 'rtc-ds1307 0-0068', hctosys: true, max_freq: 64 },
	pps: { ok: true, alive: true, name: 'pps.-1', sec: 1797671810, nsec: 995130075, seq: 4001, offset_us: -4869 },
	ntp: { ok: true, synced: true, freq_ppm: 1.25, offset_us: -120, esterr_us: 350, maxerr_us: 12000, status: 1 },
	eeprom: { ok: true, size: 4096, used: 8, crc32: 0x12345678 }
};

const root = path.resolve(__dirname, '..');
const sampleChrony = {
	ok: true, installed: true, nts_active: 8, nts_server: true, pps_refclock: true,
	tracking: {
		ref_id: '0E8B3C6B', ref_name: 'time.nplindia.in', stratum: 2, ref_time: 1797673657,
		sys_offset_s: 0.000012, last_offset_s: -0.00015, rms_offset_s: 0.00045,
		freq_ppm: -14.297, resid_freq_ppm: -0.12, skew_ppm: 0.85,
		root_delay_s: 0.036, root_disp_s: 0.0018, update_iv_s: 64.2, leap: 'Normal'
	},
	activity: { online: 14, offline: 0, burst_online: 0, burst_offline: 0, unresolved: 0 },
	serverstats: {
		ntp_rx: 42, ntp_drop: 0, cmd_rx: 120, cmd_drop: 0, log_drop: 0,
		ntske_acc: 3, ntske_drop: 0, ntp_auth: 9, ntp_xleave: 0, ts_held: 0, ts_span: 0,
		rx_daemon_ts: 0, tx_daemon_ts: 42, rx_kernel_ts: 42, tx_kernel_ts: 0, rx_hw_ts: 0, tx_hw_ts: 0
	},
	sources: [
		{ mode: '^', state: '*', name: 'time.nplindia.in', stratum: 1, poll: 6, reach: '377', last_rx: 12,
		  orig_offset_s: 0.0001, adj_offset_s: 0.0001, err_s: 0.019,
		  stats: { np: 8, nr: 5, span: 420, freq_ppm: -0.4, skew_ppm: 1.2, est_offset_s: 0.0001, std_dev_s: 0.0002 },
		  auth: { mode: 'NTS', key_id: 1, type: 15, klen: 256, last_s: 120, atmp: 0, nak: 0, cookies: 8, clen: 100 },
		  sel: { sel_state: 'S', auth_ok: true, last_s: 12, score: 1.0, lo_s: -0.01, hi_s: 0.01, leap: 'Normal' } }
	],
	ntpdata: [
		{ remote: '14.139.60.107', remote_id: '0E8B3C6B', port: 123, local: '120.60.105.193', leap: 'Normal',
		  version: 4, mode: 'Server', stratum: 1, poll: 6, precision: -26, root_delay_s: 0.0001, root_disp_s: 0.0001,
		  ref_id: 'PPS', ref_time: 1797673657, offset_s: 0.0001, peer_delay_s: 0.038, peer_disp_s: 0.0004,
		  resp_time_s: 0.00004, jitter_asym: 0, tests: '111 111 1111', interleaved: false, auth: true,
		  tx_ts: 'Daemon', rx_ts: 'Kernel', total_tx: 8, total_rx: 8, valid_rx: 8, good_rx: 8, kernel_rx: 8 }
	],
	clients: [
		{ ip: '192.168.1.81', host: 'mr90x', mac: '00:eb:d8:cc:93:d1', iface: 'br-lan',
		  ntp_pkts: 12, ntp_drop: 0, ntp_iv: 6, ntp_last_s: 18, cmd_pkts: 0, cmd_drop: 0, cmd_last_s: null }
	],
	history: [
		['2026-12-19 09:49:00', 0.0002, -14.2, 0.036, 0.0018, 2],
		['2026-12-19 09:50:00', 0.000012, -14.297, 0.036, 0.0018, 2]
	]
};

const rpcMock = (spec) => {
	if (spec.method === 'status') return sampleStatus;
	if (spec.method === 'history') return { samples: [[1797671809, 49.75, 10, -4800, 1.2, 1, 0], [1797671811, 49.75, 12, -4869, 1.25, 1, 0]] };
	if (spec.method === 'eeprom') return { ok: true, offset: 0, len: 16, size: 4096, hex: '4453333233314f4bffffffffffffffff' };
	if (spec.method === 'chrony') return sampleChrony;
	if (spec.method === 'chrony_client_lookup') return { ok: true, query: 'mr90x', total: 1, matched: 1, clients: sampleChrony.clients };
	return { ok: true, msg: 'ok' };
};

(async () => {
	const dash = loadLuciModule(path.join(root, 'htdocs/luci-static/resources/view/status/rtc/dashboard.js'), rpcMock);
	const dashTree = dash.mod.render(await dash.mod.load());
	const dashJson = JSON.stringify(dashTree);
	assert.strictEqual(dashTree.tag, 'div');
	assert(dashJson.includes('49.75 °C'));
	assert(dashJson.includes('#4001'));
	assert(dashJson.includes('DS3231OK'));
	assert.strictEqual(dash.sandbox._pollIv, undefined, 'default ui_refresh_s=0 must defer to LuCI pollinterval');

	const cfg = loadLuciModule(path.join(root, 'htdocs/luci-static/resources/view/status/rtc/config.js'), rpcMock);
	await cfg.mod.load();
	const cfgJson = JSON.stringify(cfg.mod.render());
	assert(cfgJson.includes('aging_offset') && cfgJson.includes('ui_refresh_s') && cfgJson.includes('sqw_rate'));

	const inc = loadLuciModule(path.join(root, 'htdocs/luci-static/resources/view/status/include/26_rtc.js'), rpcMock);
	const incTree = inc.mod.render(await inc.mod.load());
	const incJson = JSON.stringify(incTree);
	assert.strictEqual(incTree.tag, 'table');
	assert(incJson.includes('49.75 °C') && incJson.includes('#4001'));

	assert(incJson.includes('time.nplindia.in') && incJson.includes('8 NTS'));

	const ch = loadLuciModule(path.join(root, 'htdocs/luci-static/resources/view/status/rtc/chrony.js'), rpcMock);
	const chTree = ch.mod.render(await ch.mod.load());
	const chJson = JSON.stringify(chTree);
	assert.strictEqual(chTree.tag, 'div');
	assert(chJson.includes('time.nplindia.in') && chJson.includes('mr90x') && chJson.includes('00:eb:d8:cc:93:d1'));
	assert.strictEqual(ch.sandbox._pollIv, undefined, 'chrony.js must defer to LuCI pollinterval when ui_refresh_s=0');

	console.log('  [PASS] LuCI RTC dashboard, chrony, config & 26_rtc overview views rendered cleanly');
})().catch((e) => {
	console.error(e);
	process.exit(1);
});
