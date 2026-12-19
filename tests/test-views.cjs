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
const rpcMock = (spec) => {
	if (spec.method === 'status') return sampleStatus;
	if (spec.method === 'history') return { samples: [[1797671809, 49.75, 10, -4800, 1.2, 1, 0], [1797671811, 49.75, 12, -4869, 1.25, 1, 0]] };
	if (spec.method === 'eeprom') return { ok: true, offset: 0, len: 16, size: 4096, hex: '4453333233314f4bffffffffffffffff' };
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

	console.log('  [PASS] LuCI RTC dashboard, config & 26_rtc overview views rendered cleanly');
})().catch((e) => {
	console.error(e);
	process.exit(1);
});
