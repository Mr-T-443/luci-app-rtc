/* SPDX-License-Identifier: GPL-2.0-or-later */
/*
 * Direct DS3231 I2C register driver, /dev/rtc0 sync, PPS monitor,
 * kernel adjtimex() clock discipline reader, and AT24C32 EEPROM inspector.
 */
#define _GNU_SOURCE
#include "rtcd.h"

#include <errno.h>
#include <fcntl.h>
#include <linux/i2c-dev.h>
#include <linux/rtc.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/stat.h>
#include <sys/time.h>
#include <sys/timex.h>
#include <time.h>
#include <unistd.h>

#define MIN_VALID_EPOCH 1767225600LL /* 2026-01-01 00:00:00 UTC */

static uint8_t bcd2bin(uint8_t v)
{
	return (uint8_t)(((v >> 4) * 10U) + (v & 0x0FU));
}

static uint8_t bin2bcd(int v)
{
	if (v < 0)
		v = 0;
	if (v > 99)
		v = 99;
	return (uint8_t)(((v / 10) << 4) | (v % 10));
}

static void trim_copy(char *dst, size_t dsz, const char *src)
{
	size_t n;

	if (!dst || dsz == 0)
		return;
	dst[0] = '\0';
	if (!src)
		return;
	while (*src == ' ' || *src == '\t')
		src++;
	n = strcspn(src, "\r\n");
	while (n > 0 && (src[n - 1] == ' ' || src[n - 1] == '\t'))
		n--;
	if (n >= dsz)
		n = dsz - 1;
	memcpy(dst, src, n);
	dst[n] = '\0';
}

static void build_path(const char *root, const char *rel, char *out, size_t cap)
{
	if (root && root[0])
		snprintf(out, cap, "%.80s%.160s", root, rel);
	else
		snprintf(out, cap, "%.240s", rel);
}

static int read_sys_file(const char *root, const char *rel, char *buf, size_t sz)
{
	char path[256];
	int fd;
	ssize_t n;

	build_path(root, rel, path, sizeof(path));
	fd = open(path, O_RDONLY | O_CLOEXEC);
	if (fd < 0)
		return -1;
	n = read(fd, buf, sz - 1);
	close(fd);
	if (n < 0)
		return -1;
	buf[n] = '\0';
	return (int)n;
}

static int open_i2c_dev(const struct rtcd_cfg *c)
{
	char path[64];
	int fd;

	snprintf(path, sizeof(path), "/dev/i2c-%d", c->i2c_bus);
	fd = open(path, O_RDWR | O_CLOEXEC);
	if (fd < 0)
		return -1;
	if (ioctl(fd, I2C_SLAVE_FORCE, c->i2c_addr) != 0) {
		close(fd);
		return -1;
	}
	return fd;
}

static bool mock_regs_read(const struct rtcd_cfg *c, uint8_t regs[DS3231_REG_COUNT])
{
	char path[256];
	int fd;
	ssize_t n;

	snprintf(path, sizeof(path), "%.80s/mock_ds3231.bin", c->sys_root);
	fd = open(path, O_RDONLY | O_CLOEXEC);
	if (fd < 0)
		return false;
	n = read(fd, regs, DS3231_REG_COUNT);
	close(fd);
	return n == DS3231_REG_COUNT;
}

static bool mock_reg_write(const struct rtcd_cfg *c, uint8_t reg, uint8_t val)
{
	char path[256];
	uint8_t regs[DS3231_REG_COUNT];
	int fd;

	if (reg >= DS3231_REG_COUNT || !mock_regs_read(c, regs))
		return false;
	regs[reg] = val;
	snprintf(path, sizeof(path), "%.80s/mock_ds3231.bin", c->sys_root);
	fd = open(path, O_WRONLY | O_CLOEXEC);
	if (fd < 0)
		return false;
	ssize_t n = write(fd, regs, DS3231_REG_COUNT);
	close(fd);
	return n == DS3231_REG_COUNT;
}

static bool i2c_read_regs(const struct rtcd_cfg *c, uint8_t regs[DS3231_REG_COUNT])
{
	uint8_t start = 0x00;
	int fd;
	ssize_t n;

	if (c->sys_root[0])
		return mock_regs_read(c, regs);
	fd = open_i2c_dev(c);
	if (fd < 0)
		return false;
	if (write(fd, &start, 1) != 1) {
		close(fd);
		return false;
	}
	n = read(fd, regs, DS3231_REG_COUNT);
	close(fd);
	return n == DS3231_REG_COUNT;
}

static bool i2c_write_reg(const struct rtcd_cfg *c, uint8_t reg, uint8_t val)
{
	uint8_t pair[2] = { reg, val };
	int fd;
	ssize_t n;

	if (c->sys_root[0])
		return mock_reg_write(c, reg, val);
	fd = open_i2c_dev(c);
	if (fd < 0)
		return false;
	n = write(fd, pair, 2);
	close(fd);
	return n == 2;
}

static int decode_hour_reg(uint8_t h)
{
	if (h & 0x40U) {
		int hr = bcd2bin(h & 0x1FU);
		if (h & 0x20U)
			hr = (hr == 12) ? 12 : (hr + 12);
		else
			hr = (hr == 12) ? 0 : hr;
		return hr;
	}
	return bcd2bin(h & 0x3FU);
}

static int64_t decode_ds3231_epoch(const uint8_t r[DS3231_REG_COUNT])
{
	struct tm tm;
	int yr;

	memset(&tm, 0, sizeof(tm));
	tm.tm_sec = bcd2bin(r[0] & 0x7FU);
	tm.tm_min = bcd2bin(r[1] & 0x7FU);
	tm.tm_hour = decode_hour_reg(r[2]);
	tm.tm_mday = bcd2bin(r[4] & 0x3FU);
	tm.tm_mon = (int)bcd2bin(r[5] & 0x1FU) - 1;
	yr = 2000 + (int)bcd2bin(r[6]) + ((r[5] & 0x80U) ? 100 : 0);
	tm.tm_year = yr - 1900;
	if (tm.tm_mday < 1 || tm.tm_mon < 0 || tm.tm_mon > 11)
		return 0;
	return (int64_t)timegm(&tm);
}

static void decode_alarms(const uint8_t r[DS3231_REG_COUNT], struct ds3231_snap *sn)
{
	sn->a1.enabled = (r[0x0E] & 0x01U) != 0;
	sn->a1.triggered = (r[0x0F] & 0x01U) != 0;
	sn->a1.sec = bcd2bin(r[0x07] & 0x7FU);
	sn->a1.min = bcd2bin(r[0x08] & 0x7FU);
	sn->a1.hour = (uint8_t)decode_hour_reg(r[0x09] & 0x7FU);
	sn->a1.dy_dt = (r[0x0A] & 0x40U) != 0;
	sn->a1.day_date = bcd2bin(r[0x0A] & 0x3FU);
	sn->a1.mask = (uint8_t)(((r[0x07] >> 7) & 1U) | (((r[0x08] >> 7) & 1U) << 1) |
				(((r[0x09] >> 7) & 1U) << 2) | (((r[0x0A] >> 7) & 1U) << 3));

	sn->a2.enabled = (r[0x0E] & 0x02U) != 0;
	sn->a2.triggered = (r[0x0F] & 0x02U) != 0;
	sn->a2.sec = 0;
	sn->a2.min = bcd2bin(r[0x0B] & 0x7FU);
	sn->a2.hour = (uint8_t)decode_hour_reg(r[0x0C] & 0x7FU);
	sn->a2.dy_dt = (r[0x0D] & 0x40U) != 0;
	sn->a2.day_date = bcd2bin(r[0x0D] & 0x3FU);
	sn->a2.mask = (uint8_t)(((r[0x0B] >> 7) & 1U) | (((r[0x0C] >> 7) & 1U) << 1) |
				(((r[0x0D] >> 7) & 1U) << 2));
}

static void decode_regs(const uint8_t r[DS3231_REG_COUNT], struct ds3231_snap *sn)
{
	int16_t traw = (int16_t)(((uint16_t)r[0x11] << 8) | r[0x12]);

	memcpy(sn->regs, r, DS3231_REG_COUNT);
	sn->i2c_ok = true;
	sn->rtc_epoch_s = decode_ds3231_epoch(r);
	sn->eosc_stopped = (r[0x0E] & 0x80U) != 0;
	sn->bbsqw = (r[0x0E] & 0x40U) != 0;
	sn->conv_busy = (r[0x0E] & 0x20U) != 0;
	sn->sqw_rate = (uint8_t)((r[0x0E] >> 3) & 0x03U);
	sn->intcn = (r[0x0E] & 0x04U) != 0;
	sn->osf = (r[0x0F] & 0x80U) != 0;
	sn->en32khz = (r[0x0F] & 0x08U) != 0;
	sn->busy = (r[0x0F] & 0x04U) != 0;
	sn->aging_offset = (int8_t)r[0x10];
	sn->temp_mc = (int32_t)(traw >> 6) * 250;
	decode_alarms(r, sn);
}

static void poll_sysfs_rtc(const struct rtcd_cfg *c, struct ds3231_snap *sn)
{
	char rel[128], buf[64];

	snprintf(rel, sizeof(rel), "/sys/class/rtc/%.32s/name", c->rtc_sys);
	if (read_sys_file(c->sys_root, rel, buf, sizeof(buf)) <= 0) {
		sn->sysfs_rtc_ok = false;
		return;
	}
	sn->sysfs_rtc_ok = true;
	trim_copy(sn->rtc_name, sizeof(sn->rtc_name), buf);
	snprintf(rel, sizeof(rel), "/sys/class/rtc/%.32s/hctosys", c->rtc_sys);
	sn->hctosys = (read_sys_file(c->sys_root, rel, buf, sizeof(buf)) > 0 && buf[0] == '1');
	snprintf(rel, sizeof(rel), "/sys/class/rtc/%.32s/max_user_freq", c->rtc_sys);
	if (read_sys_file(c->sys_root, rel, buf, sizeof(buf)) > 0)
		sn->max_user_freq = (uint32_t)strtoul(buf, NULL, 10);
	if (!sn->i2c_ok) {
		snprintf(rel, sizeof(rel), "/sys/class/rtc/%.32s/since_epoch", c->rtc_sys);
		if (read_sys_file(c->sys_root, rel, buf, sizeof(buf)) > 0)
			sn->rtc_epoch_s = strtoll(buf, NULL, 10);
	}
}

static void poll_pps(const struct rtcd_cfg *c, struct ds3231_snap *sn)
{
	char rel[128], buf[96];
	char *dot, *hash;
	long long sec, nsec, seq;

	if (!c->pps_sys[0]) {
		sn->pps_ok = false;
		return;
	}
	snprintf(rel, sizeof(rel), "/sys/class/pps/%.32s/assert", c->pps_sys);
	if (read_sys_file(c->sys_root, rel, buf, sizeof(buf)) <= 0) {
		sn->pps_ok = false;
		return;
	}
	dot = strchr(buf, '.');
	hash = dot ? strchr(dot + 1, '#') : NULL;
	if (!dot || !hash) {
		sn->pps_ok = false;
		return;
	}
	sec = strtoll(buf, NULL, 10);
	nsec = strtoll(dot + 1, NULL, 10);
	seq = strtoll(hash + 1, NULL, 10);
	sn->pps_ok = true;
	sn->pps_sec = sec;
	sn->pps_nsec = (int32_t)nsec;
	sn->pps_alive = (sn->prev_pps_seq > 0 && (uint64_t)seq > sn->prev_pps_seq);
	sn->prev_pps_seq = (uint64_t)seq;
	sn->pps_seq = (uint64_t)seq;
	sn->pps_offset_us = (nsec >= 500000000LL) ? (int32_t)((nsec - 1000000000LL) / 1000LL)
						  : (int32_t)(nsec / 1000LL);
	snprintf(rel, sizeof(rel), "/sys/class/pps/%.32s/name", c->pps_sys);
	if (read_sys_file(c->sys_root, rel, buf, sizeof(buf)) > 0)
		trim_copy(sn->pps_name, sizeof(sn->pps_name), buf);
}

static void poll_adjtimex(struct ds3231_snap *sn)
{
	struct timex tx;

	memset(&tx, 0, sizeof(tx));
	if (adjtimex(&tx) < 0) {
		sn->ntp_ok = false;
		return;
	}
	sn->ntp_ok = true;
	sn->ntp_synced = (tx.status & STA_UNSYNC) == 0;
	sn->adj_status = tx.status;
	/* tx.freq is scaled ppm * 65536 -> convert to ppb */
	sn->adj_freq_ppb = (int32_t)(((int64_t)tx.freq * 1000LL) >> 16);
	sn->adj_offset_us = (tx.status & STA_NANO) ? (int32_t)(tx.offset / 1000L) : (int32_t)tx.offset;
	sn->adj_esterr_us = (int32_t)tx.esterror;
	sn->adj_maxerr_us = (int32_t)tx.maxerror;
}

static uint32_t crc32_update(uint32_t crc, const uint8_t *buf, size_t n)
{
	size_t i;
	int b;

	for (i = 0; i < n; i++) {
		crc ^= buf[i];
		for (b = 0; b < 8; b++)
			crc = (crc >> 1) ^ (0xEDB88320U & (uint32_t)(-(int)(crc & 1U)));
	}
	return crc;
}

static void poll_eeprom_meta(const struct rtcd_cfg *c, struct ds3231_snap *sn)
{
	char path[256];
	uint8_t buf[512];
	int fd;
	ssize_t n;
	uint32_t total = 0, used = 0, crc = 0xFFFFFFFFU;

	if (!c->eeprom_path[0]) {
		sn->eeprom_ok = false;
		return;
	}
	build_path(c->sys_root, c->eeprom_path, path, sizeof(path));
	fd = open(path, O_RDONLY | O_CLOEXEC);
	if (fd < 0) {
		sn->eeprom_ok = false;
		return;
	}
	while ((n = read(fd, buf, sizeof(buf))) > 0 && total < 65536U) {
		ssize_t i;

		crc = crc32_update(crc, buf, (size_t)n);
		for (i = 0; i < n; i++) {
			if (buf[i] != 0xFFU)
				used++;
		}
		total += (uint32_t)n;
	}
	close(fd);
	sn->eeprom_ok = total > 0;
	sn->eeprom_size = total;
	sn->eeprom_used = used;
	sn->eeprom_crc32 = crc ^ 0xFFFFFFFFU;
}

void ds3231_poll(struct rtcd_state *s, uint64_t now_ms)
{
	uint8_t regs[DS3231_REG_COUNT];
	int64_t wms;

	s->st.polls++;
	s->st.last_poll_mono_ms = now_ms;
	wms = rtcd_wall_ms();
	s->snap.sys_wall_ms = wms;

	if (i2c_read_regs(&s->cfg, regs)) {
		decode_regs(regs, &s->snap);
	} else {
		s->snap.i2c_ok = false;
		s->st.i2c_err++;
	}
	poll_sysfs_rtc(&s->cfg, &s->snap);
	if (s->snap.rtc_epoch_s > 0 && wms > 0) {
		int64_t diff = (s->snap.rtc_epoch_s * 1000LL) - wms;
		/* RTC has 1-second resolution; subtract sub-second phase of sys clock */
		int64_t rem = wms % 1000LL;
		diff += rem;
		if (diff > 2000000000LL) diff = 2000000000LL;
		if (diff < -2000000000LL) diff = -2000000000LL;
		s->snap.drift_ms = (int32_t)diff;
	}
	poll_pps(&s->cfg, &s->snap);
	poll_adjtimex(&s->snap);
	if ((s->eeprom_poll_div++ % 30U) == 0U)
		poll_eeprom_meta(&s->cfg, &s->snap);
	ring_push(s);
	s->state_dirty = true;
}

static bool write_if_changed(const struct rtcd_cfg *c, uint8_t reg, uint8_t cur, uint8_t want)
{
	return (cur == want) || i2c_write_reg(c, reg, want);
}

static uint8_t build_ctrl_reg(const struct rtcd_cfg *c, uint8_t cur)
{
	uint8_t v = (uint8_t)((cur & 0x23U) | ((uint8_t)(c->sqw_rate & 3) << 3));

	if (!c->eosc_enable) v |= 0x80U;
	if (c->bbsqw) v |= 0x40U;
	if (c->intcn) v |= 0x04U;
	return v;
}

bool ds3231_apply_cfg(struct rtcd_state *s, char *msg, size_t mcap)
{
	uint8_t regs[DS3231_REG_COUNT], ctrl, stat, ag;
	int off = s->cfg.aging_offset;

	if (!i2c_read_regs(&s->cfg, regs)) {
		snprintf(msg, mcap, "I2C read failed");
		return false;
	}
	ctrl = build_ctrl_reg(&s->cfg, regs[0x0E]);
	stat = (uint8_t)((regs[0x0F] & 0xF7U) | (s->cfg.en32khz ? 0x08U : 0x00U));
	if (off < -128) off = -128;
	if (off > 127) off = 127;
	ag = (uint8_t)(int8_t)off;
	if (!write_if_changed(&s->cfg, 0x0E, regs[0x0E], ctrl) ||
	    !write_if_changed(&s->cfg, 0x0F, regs[0x0F], stat) ||
	    !write_if_changed(&s->cfg, 0x10, regs[0x10], ag)) {
		snprintf(msg, mcap, "I2C register write failed");
		return false;
	}
	snprintf(msg, mcap, "DS3231 config applied (0x0E=0x%02x 0x0F=0x%02x 0x10=%d)",
		 ctrl, stat, (int)(int8_t)ag);
	return true;
}

static bool write_time_i2c(const struct rtcd_cfg *c, const struct tm *tm)
{
	int yr = tm->tm_year + 1900;
	uint8_t cent = (yr >= 2100) ? 0x80U : 0x00U;
	uint8_t w[7];
	int i;

	w[0] = bin2bcd(tm->tm_sec);
	w[1] = bin2bcd(tm->tm_min);
	w[2] = bin2bcd(tm->tm_hour);
	w[3] = (uint8_t)(tm->tm_wday + 1);
	w[4] = bin2bcd(tm->tm_mday);
	w[5] = (uint8_t)(bin2bcd(tm->tm_mon + 1) | cent);
	w[6] = bin2bcd(yr % 100);
	for (i = 0; i < 7; i++) {
		if (!i2c_write_reg(c, (uint8_t)i, w[i]))
			return false;
	}
	return true;
}

static bool write_time_rtcdev(const struct rtcd_cfg *c, const struct tm *tm)
{
	struct rtc_time rt;
	int fd, rc;

	fd = open(c->rtc_dev, O_RDWR | O_CLOEXEC);
	if (fd < 0)
		return false;
	memset(&rt, 0, sizeof(rt));
	rt.tm_sec = tm->tm_sec;
	rt.tm_min = tm->tm_min;
	rt.tm_hour = tm->tm_hour;
	rt.tm_mday = tm->tm_mday;
	rt.tm_mon = tm->tm_mon;
	rt.tm_year = tm->tm_year;
	rt.tm_wday = tm->tm_wday;
	rc = ioctl(fd, RTC_SET_TIME, &rt);
	close(fd);
	return rc == 0;
}

bool ds3231_sync_sys_to_rtc(struct rtcd_state *s, bool force, char *msg, size_t mcap)
{
	time_t now = time(NULL);
	struct tm tm;
	bool ok;

	if (!force && (int64_t)now < MIN_VALID_EPOCH) {
		snprintf(msg, mcap, "refused: system clock < 2026");
		s->st.syncs_err++;
		return false;
	}
	if (!force && s->snap.ntp_ok && !s->snap.ntp_synced) {
		snprintf(msg, mcap, "refused: kernel NTP unsynced (use force to override)");
		s->st.syncs_err++;
		return false;
	}
	gmtime_r(&now, &tm);
	ok = s->cfg.sys_root[0] ? write_time_i2c(&s->cfg, &tm)
				: (write_time_rtcdev(&s->cfg, &tm) || write_time_i2c(&s->cfg, &tm));
	if (!ok) {
		snprintf(msg, mcap, "failed to write hardware RTC");
		s->st.syncs_err++;
		return false;
	}
	s->st.syncs_ok++;
	s->st.last_sync_mono_ms = rtcd_mono_ms();
	s->st.last_sync_wall_s = (uint64_t)now;
	snprintf(msg, mcap, "synced system UTC (%lld) -> DS3231", (long long)now);
	return true;
}

bool ds3231_sync_rtc_to_sys(struct rtcd_state *s, bool force, char *msg, size_t mcap)
{
	struct timeval tv;

	if (!s->snap.i2c_ok || s->snap.rtc_epoch_s < MIN_VALID_EPOCH) {
		snprintf(msg, mcap, "refused: RTC epoch invalid");
		return false;
	}
	if (!force && s->snap.osf) {
		snprintf(msg, mcap, "refused: OSF battery-stop flag is set");
		return false;
	}
	if (s->cfg.sys_root[0]) {
		snprintf(msg, mcap, "dry-run: would set system UTC to %lld", (long long)s->snap.rtc_epoch_s);
		return true;
	}
	tv.tv_sec = (time_t)s->snap.rtc_epoch_s;
	tv.tv_usec = 0;
	if (settimeofday(&tv, NULL) != 0) {
		snprintf(msg, mcap, "settimeofday failed: %s", strerror(errno));
		return false;
	}
	snprintf(msg, mcap, "restored system UTC from DS3231 (%lld)", (long long)s->snap.rtc_epoch_s);
	return true;
}

bool ds3231_force_conv(struct rtcd_state *s, char *msg, size_t mcap)
{
	uint8_t regs[DS3231_REG_COUNT];

	if (!i2c_read_regs(&s->cfg, regs)) {
		snprintf(msg, mcap, "I2C read failed");
		return false;
	}
	if (!i2c_write_reg(&s->cfg, 0x0E, (uint8_t)(regs[0x0E] | 0x20U))) {
		snprintf(msg, mcap, "I2C write CONV failed");
		return false;
	}
	snprintf(msg, mcap, "triggered DS3231 TCXO temperature conversion");
	return true;
}

bool ds3231_clear_flags(struct rtcd_state *s, bool osf, bool a1, bool a2, char *msg, size_t mcap)
{
	uint8_t regs[DS3231_REG_COUNT], mask = 0, next;

	if (!i2c_read_regs(&s->cfg, regs)) {
		snprintf(msg, mcap, "I2C read failed");
		return false;
	}
	if (osf) mask |= 0x80U;
	if (a2) mask |= 0x02U;
	if (a1) mask |= 0x01U;
	next = (uint8_t)(regs[0x0F] & (uint8_t)~mask);
	if (!i2c_write_reg(&s->cfg, 0x0F, next)) {
		snprintf(msg, mcap, "I2C write 0x0F failed");
		return false;
	}
	snprintf(msg, mcap, "cleared status flags (0x0F: 0x%02x -> 0x%02x)", regs[0x0F], next);
	return true;
}

bool ds3231_set_aging(struct rtcd_state *s, int offset, char *msg, size_t mcap)
{
	if (offset < -128 || offset > 127) {
		snprintf(msg, mcap, "aging_offset must be -128..127");
		return false;
	}
	if (!i2c_write_reg(&s->cfg, 0x10, (uint8_t)(int8_t)offset)) {
		snprintf(msg, mcap, "I2C write 0x10 failed");
		return false;
	}
	s->cfg.aging_offset = offset;
	snprintf(msg, mcap, "aging offset set to %d (~%.1f ppm)", offset, offset * 0.1);
	return true;
}

bool ds3231_set_ctrl(struct rtcd_state *s, int sqw_rate, bool intcn, bool bbsqw,
		     bool eosc_enable, bool en32khz, char *msg, size_t mcap)
{
	uint8_t regs[DS3231_REG_COUNT], ctrl, stat;

	if (sqw_rate < 0 || sqw_rate > 3) {
		snprintf(msg, mcap, "sqw_rate must be 0..3");
		return false;
	}
	if (!i2c_read_regs(&s->cfg, regs)) {
		snprintf(msg, mcap, "I2C read failed");
		return false;
	}
	s->cfg.sqw_rate = sqw_rate;
	s->cfg.intcn = intcn;
	s->cfg.bbsqw = bbsqw;
	s->cfg.eosc_enable = eosc_enable;
	s->cfg.en32khz = en32khz;
	ctrl = build_ctrl_reg(&s->cfg, regs[0x0E]);
	stat = (uint8_t)((regs[0x0F] & 0xF7U) | (en32khz ? 0x08U : 0x00U));
	if (!write_if_changed(&s->cfg, 0x0E, regs[0x0E], ctrl) ||
	    !write_if_changed(&s->cfg, 0x0F, regs[0x0F], stat)) {
		snprintf(msg, mcap, "I2C register write failed");
		return false;
	}
	snprintf(msg, mcap, "DS3231 ctrl updated (0x0E=0x%02x 0x0F=0x%02x)", ctrl, stat);
	return true;
}

static bool write_alarm1_regs(const struct rtcd_cfg *c, int hour, int min, int sec,
			      int dd, bool dy_dt, int mask)
{
	uint8_t r7 = (uint8_t)(bin2bcd(sec) | ((mask & 1) ? 0x80U : 0U));
	uint8_t r8 = (uint8_t)(bin2bcd(min) | ((mask & 2) ? 0x80U : 0U));
	uint8_t r9 = (uint8_t)(bin2bcd(hour) | ((mask & 4) ? 0x80U : 0U));
	uint8_t rA = (uint8_t)(bin2bcd(dd) | (dy_dt ? 0x40U : 0U) | ((mask & 8) ? 0x80U : 0U));

	return i2c_write_reg(c, 0x07, r7) && i2c_write_reg(c, 0x08, r8) &&
	       i2c_write_reg(c, 0x09, r9) && i2c_write_reg(c, 0x0A, rA);
}

static bool write_alarm2_regs(const struct rtcd_cfg *c, int hour, int min,
			      int dd, bool dy_dt, int mask)
{
	uint8_t rB = (uint8_t)(bin2bcd(min) | ((mask & 1) ? 0x80U : 0U));
	uint8_t rC = (uint8_t)(bin2bcd(hour) | ((mask & 2) ? 0x80U : 0U));
	uint8_t rD = (uint8_t)(bin2bcd(dd) | (dy_dt ? 0x40U : 0U) | ((mask & 4) ? 0x80U : 0U));

	return i2c_write_reg(c, 0x0B, rB) && i2c_write_reg(c, 0x0C, rC) &&
	       i2c_write_reg(c, 0x0D, rD);
}

bool ds3231_set_alarm(struct rtcd_state *s, int which, bool enable, int hour, int min,
		      int sec, int day_date, bool dy_dt, int mask, char *msg, size_t mcap)
{
	uint8_t regs[DS3231_REG_COUNT], bit, next_ctrl;
	bool ok;

	if (which != 1 && which != 2) {
		snprintf(msg, mcap, "alarm must be 1 or 2");
		return false;
	}
	if (!i2c_read_regs(&s->cfg, regs)) {
		snprintf(msg, mcap, "I2C read failed");
		return false;
	}
	ok = (which == 1) ? write_alarm1_regs(&s->cfg, hour, min, sec, day_date, dy_dt, mask)
			  : write_alarm2_regs(&s->cfg, hour, min, day_date, dy_dt, mask);
	bit = (which == 1) ? 0x01U : 0x02U;
	next_ctrl = enable ? (uint8_t)(regs[0x0E] | bit) : (uint8_t)(regs[0x0E] & (uint8_t)~bit);
	if (!ok || !i2c_write_reg(&s->cfg, 0x0E, next_ctrl)) {
		snprintf(msg, mcap, "I2C alarm write failed");
		return false;
	}
	snprintf(msg, mcap, "Alarm %d updated (%s)", which, enable ? "enabled" : "disabled");
	return true;
}

size_t ds3231_read_eeprom_page_json(const struct rtcd_state *s, uint32_t offset,
				    uint32_t len, char *buf, size_t cap)
{
	char path[256];
	uint8_t raw[256];
	int fd;
	ssize_t n, i;
	size_t pos;

	if (len == 0 || len > 256U)
		len = 256U;
	if (!s->cfg.eeprom_path[0])
		return (size_t)snprintf(buf, cap, "{\"ok\":false,\"error\":\"eeprom disabled\"}\n");
	build_path(s->cfg.sys_root, s->cfg.eeprom_path, path, sizeof(path));
	fd = open(path, O_RDONLY | O_CLOEXEC);
	if (fd < 0)
		return (size_t)snprintf(buf, cap, "{\"ok\":false,\"error\":\"eeprom unavailable\"}\n");
	n = pread(fd, raw, len, (off_t)offset);
	close(fd);
	if (n < 0)
		return (size_t)snprintf(buf, cap, "{\"ok\":false,\"error\":\"eeprom read failed\"}\n");
	pos = (size_t)snprintf(buf, cap, "{\"ok\":true,\"offset\":%u,\"len\":%zd,\"size\":%u,\"hex\":\"",
			       offset, n, s->snap.eeprom_size);
	for (i = 0; i < n && pos + 8 < cap; i++)
		pos += (size_t)snprintf(buf + pos, cap - pos, "%02x", raw[i]);
	pos += (size_t)snprintf(buf + pos, cap - pos, "\"}\n");
	return pos;
}
