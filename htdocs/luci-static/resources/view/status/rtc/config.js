'use strict';
'require view';
'require form';
'require uci';

function addDeviceTab(s) {
	var o = s.taboption('device', form.Flag, 'enabled', 'Enable rtcd daemon');
	o.default = '1';
	o.rmempty = false;

	o = s.taboption('device', form.Value, 'i2c_bus', 'I2C Bus Number',
		'Linux I2C bus hosting the DS3231 (e.g. 0 for /dev/i2c-0).');
	o.datatype = 'range(0,15)';
	o.default = '0';

	o = s.taboption('device', form.Value, 'i2c_addr', 'DS3231 I2C Address',
		'Standard DS3231 I2C address is 0x68.');
	o.default = '0x68';

	o = s.taboption('device', form.Value, 'rtc_dev', 'Kernel RTC Device Path');
	o.default = '/dev/rtc0';

	o = s.taboption('device', form.Value, 'rtc_sys', 'Sysfs RTC Name');
	o.default = 'rtc0';

	o = s.taboption('device', form.Value, 'pps_sys', 'Sysfs PPS Device Name (Optional)',
		'Linux PPS device wired to DS3231 SQW pin (e.g. pps0). Leave blank to disable PPS monitoring.');
	o.default = 'pps0';
	o.optional = true;

	o = s.taboption('device', form.Value, 'eeprom_path', 'AT24C32 EEPROM Sysfs Path (Optional)',
		'Path to onboard 4 KiB I2C EEPROM (e.g. /sys/bus/i2c/devices/0-0057/eeprom).');
	o.default = '/sys/bus/i2c/devices/0-0057/eeprom';
	o.optional = true;

	o = s.taboption('device', form.Value, 'poll_s', 'Hardware Poll Interval (seconds)',
		'How often rtcd samples DS3231 I2C registers, PPS, and kernel adjtimex (in-RAM only, zero disk wear).');
	o.datatype = 'range(1,60)';
	o.default = '2';

	o = s.taboption('device', form.Value, 'history_size', 'In-RAM Ring Buffer Samples');
	o.datatype = 'range(16,1800)';
	o.default = '300';
}

function addHardwareTab(s) {
	var o = s.taboption('hw', form.Flag, 'apply_on_start', 'Apply DS3231 Hardware Settings on Daemon Start',
		'When enabled, rtcd writes the register configuration below to DS3231 Control (0x0E), Status (0x0F), and Aging (0x10) on start/reload.');
	o.default = '0';
	o.rmempty = false;

	o = s.taboption('hw', form.Flag, 'eosc_enable', 'Keep Oscillator Running on Battery (EOSC=0)',
		'Must stay enabled so the CR2032 battery preserves time across power loss.');
	o.default = '1';
	o.depends('apply_on_start', '1');

	o = s.taboption('hw', form.ListValue, 'sqw_mode', 'INT/SQW Pin Mode (INTCN)');
	o.value('0', 'Square-Wave Output (Required for 1 Hz PPS)');
	o.value('1', 'Alarm Interrupt Output (INTCN=1)');
	o.default = '0';
	o.depends('apply_on_start', '1');

	o = s.taboption('hw', form.ListValue, 'sqw_rate', 'Square-Wave Frequency (RS2:RS1)');
	o.value('0', '1 Hz (Standard PPS)');
	o.value('1', '1.024 kHz');
	o.value('2', '4.096 kHz');
	o.value('3', '8.192 kHz');
	o.default = '0';
	o.depends({ apply_on_start: '1', sqw_mode: '0' });

	o = s.taboption('hw', form.Flag, 'bbsqw', 'Battery-Backed Square Wave (BBSQW)',
		'Keep SQW output active while running on VBAT (increases CR2032 current draw).');
	o.default = '0';
	o.depends('apply_on_start', '1');

	o = s.taboption('hw', form.Flag, 'en32khz', 'Enable 32.768 kHz Output Pin (EN32kHz)');
	o.default = '1';
	o.depends('apply_on_start', '1');

	o = s.taboption('hw', form.Value, 'aging_offset', 'Crystal Aging Offset (-128..+127)',
		'Signed 8-bit frequency trim (~0.1 ppm per LSB at 25 °C; positive slows the oscillator).');
	o.datatype = 'range(-128,127)';
	o.default = '0';
	o.depends('apply_on_start', '1');
}

function addSyncUiTab(s) {
	var o = s.taboption('sync_ui', form.Value, 'auto_sync_s', 'Automatic Sys → RTC Sync Interval (seconds)',
		'Periodically writes NTP-disciplined UTC time back to DS3231 (default 10800 = 3 h; 0 disables). Only writes when kernel NTP is synced and year >= 2026.');
	o.datatype = 'range(0,86400)';
	o.default = '10800';

	o = s.taboption('sync_ui', form.Value, 'ui_refresh_s', 'WebUI Refresh Interval (seconds)',
		'0 (recommended) follows OpenWrt LuCI global refresh interval (L.env.pollinterval) and respects the top-bar Auto Refresh toggle. Set 1..60 for a custom override.');
	o.datatype = 'range(0,60)';
	o.default = '0';
}

return view.extend({
	load: function() {
		return uci.load('rtc');
	},

	render: function() {
		var m = new form.Map('rtc', 'DS3231 Hardware RTC Configuration',
			'Configure the direct I2C DS3231 collector (rtcd), Pin-12 PPS monitoring, AT24C32 EEPROM, ' +
			'hardware control registers, NTP-guarded auto-sync, and LuCI refresh interval.');

		var s = m.section(form.NamedSection, 'main', 'rtc', 'Settings');
		s.addremove = false;
		s.tab('device', 'Device & Polling');
		s.tab('hw', 'DS3231 Hardware');
		s.tab('sync_ui', 'Auto Sync & WebUI');

		addDeviceTab(s);
		addHardwareTab(s);
		addSyncUiTab(s);

		return m.render();
	}
});
